import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJobClient, createJobLoop, createJobRunner, JOB_LEASE_MS, JOB_POLL_MS, JOB_RENEW_MS } from "./jobs.mjs";
import { createWorkerMonitor } from "./monitor.mjs";

const job = {
  gallery_id: 42, slug: "private-clip", extension: "mov", status: "processing", attempts: 1,
  upload_session_id: "532ac2d1-854d-42f8-a557-95541b410e33",
  lease_token: "14cb5ef5-c85e-4722-af32-467be1193778",
};
const metadata = {
  ContentLength: 1234, ContentType: "video/quicktime", ETag: '"source"',
  LastModified: new Date("2026-12-12T00:00:00Z"),
  Metadata: { "upload-session-id": job.upload_session_id, "hls-source-version": "existing-fingerprint" },
};
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  const lines = [];
  const monitor = createWorkerMonitor({
    sampleScratch: async () => 10 * 1024 ** 3, emit: line => lines.push(line),
    now: () => Date.now(),
  });
  const effects = {
    client: { claim: vi.fn(async () => job), renew: vi.fn(async () => true), finish: vi.fn(async () => true) },
    headObject: vi.fn(async () => metadata),
    processSource: vi.fn(async () => {}),
    updateCatalogStatus: vi.fn(async () => {}),
    monitor, logFailure: vi.fn(), now: () => Date.now(),
  };
  return { effects, monitor, lines, run: () => createJobRunner(effects)() };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-12T00:00:00Z")); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("single-worker durable processing", () => {
  it("waits on an empty claim without touching R2 or an encoder", async () => {
    const f = fixture();
    f.effects.client.claim.mockResolvedValue(null);
    expect(await f.run()).toBe(false);
    expect(f.effects.headObject).not.toHaveBeenCalled();
    expect(f.effects.updateCatalogStatus).not.toHaveBeenCalled();
    expect(f.effects.processSource).not.toHaveBeenCalled();
    expect(f.monitor.snapshot()).toMatchObject({ state: "waiting", sources_checked_total: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });
  it("verifies the owned source, preserves fingerprint inputs and scratch size, and acknowledges only after processing", async () => {
    const f = fixture();
    expect(await f.run()).toBe(true);
    expect(f.effects.processSource).toHaveBeenCalledExactlyOnceWith({
      ...metadata, Key: "portfolio-images/private-clip.mov", name: "portfolio-images/private-clip.mov",
      metadata: { size: 1234 },
    }, { assertActive: expect.any(Function), expectedSource: metadata });
    expect(f.effects.client.finish).toHaveBeenCalledExactlyOnceWith(job, true);
    expect(f.effects.processSource.mock.invocationCallOrder[0]).toBeLessThan(f.effects.client.finish.mock.invocationCallOrder[0]);
    expect(f.monitor.snapshot()).toMatchObject({ state: "waiting", sources_checked_total: 1, scans_succeeded_total: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });
  it("completes an archived job without encoding or changing catalogue visibility", async () => {
    const f = fixture();
    f.effects.client.claim.mockResolvedValue({ ...job, status: "archived" });
    await f.run();
    expect(f.effects.processSource).not.toHaveBeenCalled();
    expect(f.effects.headObject).not.toHaveBeenCalled();
    expect(f.effects.client.finish).toHaveBeenCalledWith(expect.objectContaining({ status: "archived" }), true);
  });
  it.each([null, { ...metadata, ContentLength: 0 }, { ...metadata, Metadata: {} }, { ...metadata, ContentType: "video/mp4" }])("rejects an absent/mismatched source and schedules retry", async source => {
    const f = fixture();
    f.effects.headObject.mockResolvedValue(source);
    await f.run();
    expect(f.effects.processSource).not.toHaveBeenCalled();
    expect(f.effects.client.finish).toHaveBeenCalledExactlyOnceWith(job, false);
    expect(f.effects.updateCatalogStatus).toHaveBeenCalledExactlyOnceWith(job.slug, "failed", "Could not verify promoted source.");
    expect(f.monitor.snapshot()).toMatchObject({ sources_checked_total: 1, source_failures_total: 1, scans_failed_total: 0 });
    expect(f.effects.logFailure).toHaveBeenCalledExactlyOnceWith();
  });
  it("keeps processing failures retryable without logging the error/job identity in new diagnostics", async () => {
    const f = fixture();
    f.effects.processSource.mockRejectedValue(new Error("private object https://private.invalid SECRET"));
    f.monitor.start();
    await f.run();
    f.monitor.stop();
    expect(f.effects.client.finish).toHaveBeenCalledExactlyOnceWith(job, false);
    expect(f.effects.logFailure).toHaveBeenCalledExactlyOnceWith();
    expect(f.lines.join("\n")).not.toMatch(/private-clip|private.invalid|SECRET|532ac2d1|14cb5ef5/);
  });
  it("renews a long encode without resetting heartbeat activity ages or claiming success", async () => {
    const f = fixture();
    const blocked = deferred();
    f.effects.processSource = f.monitor.track("encode", async (_source, { assertActive }) => {
      await blocked.promise;
      assertActive();
    });
    f.monitor.start();
    const running = f.run();
    await vi.advanceTimersByTimeAsync(3 * JOB_RENEW_MS);
    expect(f.effects.client.renew).toHaveBeenCalledTimes(3);
    expect(f.effects.client.finish).not.toHaveBeenCalled();
    expect(f.effects.updateCatalogStatus).not.toHaveBeenCalled();
    expect(f.monitor.snapshot()).toMatchObject({
      state: "processing", activity: "encode", activity_age_ms: 90_000,
      scan_age_ms: null, last_successful_scan_age_ms: null, sources_checked_total: 0,
    });
    blocked.resolve();
    await running;
    expect(f.effects.client.finish).toHaveBeenCalledWith(job, true);
    f.monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(["false", "reject", "hung"])("fails closed on a %s renewal, without concurrent/unbounded renewals", async renewal => {
    const f = fixture();
    const blocked = deferred();
    f.effects.client.renew.mockImplementation(() => renewal === "hung" ? new Promise(() => {})
      : renewal === "reject" ? Promise.reject(new Error("secret")) : Promise.resolve(false));
    f.effects.processSource = f.monitor.track("encode", async (_source, { assertActive }) => {
      await blocked.promise;
      assertActive();
    });
    f.monitor.start();
    const running = f.run();
    await vi.advanceTimersByTimeAsync(JOB_LEASE_MS + JOB_RENEW_MS);
    expect(f.effects.client.renew).toHaveBeenCalledTimes(1);
    expect(f.monitor.snapshot()).toMatchObject({ activity: "encode", activity_age_ms: 150_000, sources_checked_total: 0 });
    blocked.resolve();
    await running;
    expect(f.effects.client.finish).not.toHaveBeenCalled();
    expect(f.monitor.snapshot()).toMatchObject({ state: "waiting", source_failures_total: 1, sources_checked_total: 1 });
    f.monitor.stop();
  });
  it("does not start work if a slow claim has already consumed the conservative lease budget", async () => {
    const f = fixture();
    const blocked = deferred();
    f.effects.client.claim.mockReturnValue(blocked.promise);
    const running = f.run();
    await vi.advanceTimersByTimeAsync(JOB_LEASE_MS + 1);
    blocked.resolve(job);
    await running;
    expect(f.effects.headObject).not.toHaveBeenCalled();
    expect(f.effects.processSource).not.toHaveBeenCalled();
    expect(f.effects.client.finish).not.toHaveBeenCalled();
  });
  it("does not silently acknowledge an uncertain finish", async () => {
    const f = fixture();
    f.effects.client.finish.mockResolvedValue(false);
    await expect(f.run()).rejects.toThrow("completion was not confirmed");
    expect(f.monitor.snapshot()).toMatchObject({ state: "waiting", sources_checked_total: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });
  it("rejects unsafe claim paths before any R2 or processor call", async () => {
    const f = fixture();
    f.effects.client.claim.mockResolvedValue({ ...job, slug: "../other-source" });
    await expect(f.run()).rejects.toThrow("Invalid HLS job identity");
    expect(f.effects.headObject).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("job scheduling alongside legacy repair", () => {
  it("polls only jobs every five seconds and still schedules five-minute reconciliation with an empty queue", async () => {
    let time = 0;
    const runJob = vi.fn(async () => false);
    const runScan = vi.fn(async () => {});
    const sleep = vi.fn(async duration => { time += duration; });
    const step = createJobLoop({ runJob, runScan, sleep, now: () => time }, 300_000);
    for (let i = 0; i < 60; i += 1) await step();
    expect(runScan).not.toHaveBeenCalled();
    expect(sleep).toHaveBeenCalledTimes(60);
    expect(sleep).toHaveBeenLastCalledWith(JOB_POLL_MS);
    await step();
    expect(runScan).toHaveBeenCalledOnce();
    expect(runJob).toHaveBeenCalledTimes(61);
  });
  it("runs due scans between jobs, not concurrently, and measures the next interval after scan completion", async () => {
    let time = 0;
    const events = [];
    const step = createJobLoop({
      now: () => time,
      runJob: async () => { events.push("job"); time += 200_000; return true; },
      runScan: async () => { events.push("scan"); time += 100_000; },
      sleep: vi.fn(),
    }, 300_000);
    await step();
    await step();
    await step();
    expect(events).toEqual(["job", "job", "scan", "job"]);
    await step();
    expect(events).toEqual(["job", "job", "scan", "job", "job"]);
    await step();
    expect(events.at(-2)).toBe("scan");
  });
});

describe("service-role job RPC adapter", () => {
  it("passes the monitor's abort signal to the service-only aggregate RPC", async () => {
    const value = { depth: 0, runnable: 0, delayed: 0, leased: 0, expired_leases: 0, oldest_wait_ms: null };
    const request = vi.fn(async () => Response.json(value));
    const signal = new AbortController().signal;
    expect(await createJobClient(request).stats(signal)).toEqual(value);
    expect(request).toHaveBeenCalledExactlyOnceWith("rpc/gallery_processing_queue_stats", {
      method: "POST", body: "{}", signal,
    });
  });
  it("uses bounded request signals and token-conditional RPC arguments", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json([job]))
      .mockResolvedValueOnce(Response.json(true))
      .mockResolvedValueOnce(Response.json(true))
      .mockResolvedValueOnce(Response.json([{ slug: job.slug, extension: job.extension }]));
    const client = createJobClient(request);
    expect(await client.claim()).toEqual(job);
    expect(await client.renew(job)).toBe(true);
    expect(await client.finish(job, false)).toBe(true);
    expect(await client.exclusions()).toEqual([{ slug: job.slug, extension: job.extension }]);
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ job_id: 42, token: job.lease_token });
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ job_id: 42, token: job.lease_token, succeeded: false });
    for (const [, init] of request.mock.calls) expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("redacts failed RPC responses and rejects multiple claimed jobs", async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response("secret URL", { status: 500 }))
      .mockResolvedValueOnce(Response.json([job, job]));
    const client = createJobClient(request);
    await expect(client.claim()).rejects.toThrow("HLS job service request failed.");
    await expect(client.claim()).rejects.toThrow("Invalid HLS job claim response.");
  });
});
