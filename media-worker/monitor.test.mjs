import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkerMonitor, HEARTBEAT_INTERVAL_MS, QUEUE_SAMPLE_MAX_AGE_MS, QUEUE_SAMPLE_TIMEOUT_MS } from "./monitor.mjs";
import { createWorkerCycle } from "./run-cycle.mjs";

const secret = "private-object/job-id https://private.invalid SECRET_TOKEN";
const capacity = 12 * 1024 ** 3;
const queueValue = { depth: 4, runnable: 2, delayed: 1, leased: 1, expired_leases: 1, oldest_wait_ms: 12_345 };
const fields = [
  "event", "timestamp", "state", "activity", "uptime_ms", "activity_age_ms",
  "scan_age_ms", "last_successful_scan_age_ms", "scan_has_failures",
  "scans_succeeded_total", "scans_failed_total", "consecutive_scan_failures",
  "sources_checked_total", "source_failures_total", "cleanup_failures_total",
  "fatal_failures_total", "last_failure_age_ms", "scratch_available_bytes",
  "scratch_sample_age_ms", "scratch_sample_pending", "scratch_sample_failures_total",
];

function fixture(options = {}) {
  const lines = [];
  const sampleScratch = vi.fn(async () => capacity);
  const monitor = createWorkerMonitor({
    sampleScratch, emit: line => lines.push(line),
    now: () => Date.now(), wallNow: () => Date.now(), ...options,
  });
  const effects = {
    monitor,
    cleanup: vi.fn(async () => {}),
    listSources: vi.fn(async () => [{ name: secret }]),
    processSource: monitor.track("encode", vi.fn(async () => {})),
    log: vi.fn(), logFailure: vi.fn(),
  };
  return { monitor, lines, sampleScratch, effects, cycle: () => createWorkerCycle(effects)() };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-12T00:00:00Z"));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("redacted local worker heartbeat", () => {
  it("imports and constructs without loading environment files, starting IO, or making requests", async () => {
    const loadEnv = vi.spyOn(process, "loadEnvFile").mockImplementation(() => { throw new Error("environment read"); });
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network"));
    try {
      vi.resetModules();
      const { createWorkerMonitor: create } = await import("./monitor.mjs");
      const { createWorkerCycle: cycle } = await import("./run-cycle.mjs");
      const sampleScratch = vi.fn();
      const emit = vi.fn();
      create({ sampleScratch, emit });
      expect(cycle).toBeTypeOf("function");
      expect(loadEnv).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(sampleScratch).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      loadEnv.mockRestore();
      fetch.mockRestore();
    }
  });

  it("emits fixed JSON fields at startup/30 seconds/exit, without a positive health verdict or duplicate timers", async () => {
    const f = fixture();
    f.monitor.start();
    f.monitor.start();
    expect(f.lines).toHaveLength(1);
    expect(Object.keys(JSON.parse(f.lines[0]))).toEqual(fields);
    expect(JSON.parse(f.lines[0])).toMatchObject({
      event: "media_worker_heartbeat", state: "starting", activity: "starting",
      uptime_ms: 0, activity_age_ms: 0, scan_age_ms: null,
      last_successful_scan_age_ms: null, scratch_available_bytes: null,
    });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS - 1);
    expect(f.lines).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.lines).toHaveLength(2);
    expect(JSON.parse(f.lines[1])).toMatchObject({
      activity_age_ms: HEARTBEAT_INTERVAL_MS, scratch_available_bytes: capacity,
    });
    f.monitor.stop();
    expect(JSON.parse(f.lines.at(-1))).toMatchObject({ state: "stopped", activity: "stopped" });
    await vi.advanceTimersByTimeAsync(3 * HEARTBEAT_INTERVAL_MS);
    expect(f.lines).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["cleanup", "listSources", "processSource"])("never reports an incomplete scan as successful while %s is stuck", async effect => {
    const f = fixture();
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    f.effects[effect] = effect === "processSource"
      ? f.monitor.track("encode", () => blocked) : () => blocked;
    f.monitor.start();
    const running = f.cycle();
    await vi.advanceTimersByTimeAsync(4 * HEARTBEAT_INTERVAL_MS);
    const report = JSON.parse(f.lines.at(-1));
    expect(report).toMatchObject({
      state: effect === "processSource" ? "processing" : "scanning",
      activity: { cleanup: "cleanup", listSources: "listing", processSource: "encode" }[effect],
      activity_age_ms: 4 * HEARTBEAT_INTERVAL_MS, scan_age_ms: 4 * HEARTBEAT_INTERVAL_MS,
      scans_succeeded_total: 0, scans_failed_total: 0, last_successful_scan_age_ms: null,
    });
    expect(f.sampleScratch).toHaveBeenCalledTimes(5);
    expect(f.lines.join("\n")).not.toMatch(/healthy|private-object|job-id|https:|SECRET_TOKEN/);
    release(effect === "listSources" ? [] : undefined);
    await running;
    expect(f.monitor.snapshot()).toMatchObject({ state: "waiting", scans_succeeded_total: 1, scan_age_ms: null });
  });

  it("keeps the previous successful scan age increasing during stuck work, and resets step age only on real operations", async () => {
    const f = fixture();
    await f.cycle();
    await vi.advanceTimersByTimeAsync(10_000);
    f.monitor.beginScan();
    f.monitor.beginSource();
    const operation = vi.fn(async value => value);
    const encode = f.monitor.track("encode", operation);
    expect(await encode(secret)).toBe(secret);
    expect(operation).toHaveBeenCalledExactlyOnceWith(secret);
    f.monitor.start();
    await vi.advanceTimersByTimeAsync(2 * HEARTBEAT_INTERVAL_MS);
    expect(f.monitor.snapshot()).toMatchObject({
      activity: "encode", activity_age_ms: 60_000, scan_age_ms: 60_000,
      last_successful_scan_age_ms: 70_000, scans_succeeded_total: 1,
    });
    await encode(secret);
    expect(f.monitor.snapshot()).toMatchObject({ activity_age_ms: 0, scan_age_ms: 60_000 });
    f.monitor.activity(secret);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(JSON.parse(f.lines.at(-1)).activity).toBe("unknown");
    f.monitor.stop(true);
    expect(JSON.parse(f.lines.at(-1))).toMatchObject({ state: "failed", fatal_failures_total: 1, last_failure_age_ms: 0 });
    expect(f.lines.join("\n")).not.toContain(secret);
  });

  it("uses monotonic elapsed ages even if wall time jumps backward", () => {
    let elapsed = 0;
    let wall = Date.now();
    const f = fixture({ now: () => elapsed, wallNow: () => wall });
    f.monitor.beginScan();
    elapsed = 42_123;
    wall -= 60 * 60 * 1000;
    expect(f.monitor.snapshot()).toMatchObject({
      timestamp: new Date(wall).toISOString(), uptime_ms: 42_123,
      activity_age_ms: 42_123, scan_age_ms: 42_123,
    });
  });

  it.each([() => { throw new Error(secret); }, async () => { throw new Error(secret); }, async () => NaN, async () => -1])("redacts failed/invalid disk samples without stopping heartbeats", async sampleScratch => {
    const f = fixture({ sampleScratch });
    f.monitor.start();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(JSON.parse(f.lines.at(-1))).toMatchObject({
      scratch_available_bytes: null, scratch_sample_failures_total: 1,
      scratch_sample_age_ms: HEARTBEAT_INTERVAL_MS, scratch_sample_pending: false,
    });
    expect(f.lines).toHaveLength(2);
    expect(f.lines.join("\n")).not.toContain(secret);
  });

  it("bounds hung disk IO to one request and expires a previous capacity sample", async () => {
    const f = fixture();
    f.monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sampleScratch.mockImplementation(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(4 * HEARTBEAT_INTERVAL_MS);
    expect(f.sampleScratch).toHaveBeenCalledTimes(2);
    expect(f.lines).toHaveLength(5);
    expect(JSON.parse(f.lines.at(-1))).toMatchObject({
      scratch_available_bytes: null, scratch_sample_age_ms: 120_000,
      scratch_sample_pending: true, scratch_sample_failures_total: 0,
    });
  });
});

describe("scan failure accounting", () => {
  it.each(["cleanup", "processSource"])("counts caught %s failures, continues other sources, and requires a complete recovery scan", async effect => {
    const f = fixture();
    await f.cycle();
    await vi.advanceTimersByTimeAsync(5_000);
    f.effects.listSources.mockResolvedValue([{ name: secret }, { name: "second private source" }]);
    f.effects[effect] = vi.fn().mockRejectedValueOnce(new Error(secret)).mockResolvedValue(undefined);
    await f.cycle();
    const report = f.monitor.snapshot();
    expect(report).toMatchObject({
      state: "waiting", scan_has_failures: true, scans_succeeded_total: 1,
      scans_failed_total: 1, consecutive_scan_failures: 1, sources_checked_total: 3,
      last_successful_scan_age_ms: 5_000, last_failure_age_ms: 0,
      source_failures_total: effect === "processSource" ? 1 : 0,
      cleanup_failures_total: effect === "cleanup" ? 1 : 0,
    });
    expect(f.effects.logFailure).toHaveBeenCalledOnce();
    if (effect === "processSource") expect(f.effects.processSource).toHaveBeenCalledTimes(2);
    await f.cycle();
    expect(f.monitor.snapshot()).toMatchObject({
      scan_has_failures: false, scans_succeeded_total: 2, scans_failed_total: 1,
      consecutive_scan_failures: 0, last_successful_scan_age_ms: 0,
    });
    expect(JSON.stringify(report)).not.toContain(secret);
  });

  it("counts listing failures, preserves their rejection, and does not advance successful-scan time", async () => {
    const f = fixture();
    const failure = new Error(secret);
    f.effects.listSources.mockRejectedValue(failure);
    await expect(f.cycle()).rejects.toBe(failure);
    await expect(f.cycle()).rejects.toBe(failure);
    expect(f.monitor.snapshot()).toMatchObject({
      scans_failed_total: 2, consecutive_scan_failures: 2, sources_checked_total: 0,
      last_successful_scan_age_ms: null, scan_has_failures: true,
    });
    expect(f.effects.log).not.toHaveBeenCalled();
  });
});

describe("optional asynchronous queue aggregates", () => {
  it("omits queue entirely in legacy mode and constructs an enabled monitor without IO", () => {
    const sampleQueue = vi.fn();
    const legacy = fixture();
    expect(legacy.monitor.snapshot()).not.toHaveProperty("queue");
    const enabled = fixture({ sampleQueue });
    expect(enabled.monitor.snapshot().queue).toEqual({ status: "unknown", age_ms: null, value: null });
    expect(sampleQueue).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("emits the exact queue schema and refreshes accepted samples without modifying activity ages", async () => {
    const sampleQueue = vi.fn(async () => queueValue);
    const f = fixture({ sampleQueue });
    f.monitor.beginJob();
    f.monitor.activity("encode");
    f.monitor.start();
    expect(JSON.parse(f.lines[0]).queue).toEqual({ status: "unknown", age_ms: null, value: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.monitor.snapshot().queue).toEqual({ status: "ok", age_ms: 0, value: queueValue });
    expect(Object.keys(f.monitor.snapshot().queue)).toEqual(["status", "age_ms", "value"]);
    expect(Object.keys(f.monitor.snapshot().queue.value)).toEqual(Object.keys(queueValue));
    const report = f.monitor.snapshot();
    report.queue.value.depth = 999;
    expect(f.monitor.snapshot().queue.value.depth).toBe(4);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(sampleQueue).toHaveBeenCalledTimes(2);
    expect(JSON.parse(f.lines.at(-1))).toMatchObject({
      activity: "encode", activity_age_ms: HEARTBEAT_INTERVAL_MS,
      queue: { status: "ok", age_ms: HEARTBEAT_INTERVAL_MS, value: queueValue },
    });
    f.monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    () => { throw new Error(secret); },
    async () => { throw new Error(secret); },
    async () => null,
    async () => ({ ...queueValue, job_id: secret }),
    async () => ({ ...queueValue, depth: -1 }),
    async () => ({ ...queueValue, runnable: "2" }),
    async () => ({ ...queueValue, depth: 5 }),
    async () => ({ ...queueValue, expired_leases: 4 }),
    async () => ({ ...queueValue, oldest_wait_ms: null }),
    async () => ({ depth: 0, runnable: 0, delayed: 0, leased: 0, expired_leases: 0, oldest_wait_ms: 0 }),
  ])("redacts failed/invalid aggregate responses as error, never known zero", async sampleQueue => {
    const f = fixture({ sampleQueue });
    f.monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.monitor.snapshot().queue).toEqual({ status: "error", age_ms: 0, value: null });
    await f.cycle();
    expect(f.monitor.snapshot()).toMatchObject({ scans_succeeded_total: 1, source_failures_total: 0, fatal_failures_total: 0 });
    f.monitor.stop();
    expect(f.lines.join("\n")).not.toMatch(/private-object|job-id|https:|SECRET_TOKEN/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("recovers from an error on a later sample and accepts an explicitly empty queue", async () => {
    const empty = { depth: 0, runnable: 0, delayed: 0, leased: 0, expired_leases: 0, oldest_wait_ms: null };
    const sampleQueue = vi.fn().mockRejectedValueOnce(new Error(secret)).mockResolvedValue(empty);
    const f = fixture({ sampleQueue });
    f.monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.monitor.snapshot().queue.status).toBe("error");
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(f.monitor.snapshot().queue).toEqual({ status: "ok", age_ms: 0, value: empty });
    f.monitor.stop();
  });

  it("times out a hung sample, keeps only one in flight, marks it stale, and ignores its late result", async () => {
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    const sampleQueue = vi.fn().mockReturnValueOnce(blocked).mockResolvedValue(queueValue);
    const f = fixture({ sampleQueue });
    f.monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    const signal = sampleQueue.mock.calls[0][0];
    expect(signal.aborted).toBe(false);
    await f.cycle(); // An outstanding stats RPC never delays source processing.
    expect(f.monitor.snapshot().scans_succeeded_total).toBe(1);
    await vi.advanceTimersByTimeAsync(QUEUE_SAMPLE_TIMEOUT_MS);
    expect(signal.aborted).toBe(true);
    expect(f.monitor.snapshot().queue).toEqual({ status: "error", age_ms: 0, value: null });
    await vi.advanceTimersByTimeAsync(4 * HEARTBEAT_INTERVAL_MS - QUEUE_SAMPLE_TIMEOUT_MS);
    expect(sampleQueue).toHaveBeenCalledOnce();
    expect(f.lines).toHaveLength(5);
    expect(JSON.parse(f.lines.at(-1)).queue).toEqual({
      status: "stale", age_ms: 4 * HEARTBEAT_INTERVAL_MS - QUEUE_SAMPLE_TIMEOUT_MS, value: null,
    });
    release(queueValue);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.monitor.snapshot().queue.status).toBe("stale");
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(sampleQueue).toHaveBeenCalledTimes(2);
    expect(f.monitor.snapshot().queue).toEqual({ status: "ok", age_ms: 0, value: queueValue });
    f.monitor.stop();
  });

  it("withholds old successful values after 90 seconds using a monotonic age", async () => {
    let elapsed = 0;
    const f = fixture({ sampleQueue: async () => queueValue, now: () => elapsed });
    f.monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    elapsed = QUEUE_SAMPLE_MAX_AGE_MS;
    expect(f.monitor.snapshot().queue.status).toBe("ok");
    elapsed += 1;
    expect(f.monitor.snapshot().queue).toEqual({ status: "stale", age_ms: elapsed, value: null });
    f.monitor.stop();
  });

  it("aborts/stops a pending sampler without later restoring data or holding timers open", async () => {
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    const sampleQueue = vi.fn(() => blocked);
    const f = fixture({ sampleQueue });
    f.monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    f.monitor.stop();
    expect(sampleQueue.mock.calls[0][0].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    release(queueValue);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.monitor.snapshot().queue).toEqual({ status: "unknown", age_ms: null, value: null });
    expect(f.lines).toHaveLength(2);
  });
});
