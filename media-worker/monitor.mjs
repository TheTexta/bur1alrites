import { performance } from "node:perf_hooks";

export const HEARTBEAT_INTERVAL_MS = 30_000;
const SCRATCH_SAMPLE_MAX_AGE_MS = 3 * HEARTBEAT_INTERVAL_MS;
export const QUEUE_SAMPLE_TIMEOUT_MS = 10_000;
export const QUEUE_SAMPLE_MAX_AGE_MS = 3 * HEARTBEAT_INTERVAL_MS;
const QUEUE_COUNTS = ["depth", "runnable", "delayed", "leased", "expired_leases"];
const ACTIVITIES = new Set([
  "starting", "cleanup", "listing", "source", "metadata", "manifest", "catalog",
  "disk", "scratch", "download", "probe", "encode", "poster", "upload",
  "scratch_cleanup", "between_sources", "waiting", "stopped", "failed",
  "queue_claim", "queue_finish",
]);

// No environment reads or IO on import. Activity names are an allowlist, never
// source names, command arguments, exception messages or other external values.
export function createWorkerMonitor({
  sampleScratch, sampleQueue, emit, now = () => performance.now(), wallNow = () => Date.now(),
  schedule = setInterval, cancel = clearInterval,
}) {
  const startedAt = now();
  let state = "starting";
  let activity = "starting";
  let activityAt = startedAt;
  let scanAt = null;
  let lastSuccessfulScanAt = null;
  let lastFailureAt = null;
  let scanHasFailures = false;
  let scansSucceeded = 0;
  let scansFailed = 0;
  let consecutiveScanFailures = 0;
  let sourcesChecked = 0;
  let sourceFailures = 0;
  let cleanupFailures = 0;
  let fatalFailures = 0;
  let scratchBytes = null;
  let scratchAt = null;
  let scratchPending = false;
  let scratchFailures = 0;
  let queueStatus = "unknown";
  let queueAt = null;
  let queueValue = null;
  let queuePending = false;
  let cancelQueueSample = null;
  let timer = null;

  function setActivity(next) {
    activity = ACTIVITIES.has(next) ? next : "unknown";
    activityAt = now();
  }

  function snapshot() {
    const time = now();
    const age = at => at === null ? null : Math.max(0, Math.floor(time - at));
    const scratchAge = age(scratchAt);
    const queueAge = age(queueAt);
    return {
      event: "media_worker_heartbeat",
      timestamp: new Date(wallNow()).toISOString(),
      state,
      activity,
      uptime_ms: age(startedAt),
      activity_age_ms: age(activityAt),
      scan_age_ms: age(scanAt),
      last_successful_scan_age_ms: age(lastSuccessfulScanAt),
      scan_has_failures: scanHasFailures,
      scans_succeeded_total: scansSucceeded,
      scans_failed_total: scansFailed,
      consecutive_scan_failures: consecutiveScanFailures,
      sources_checked_total: sourcesChecked,
      source_failures_total: sourceFailures,
      cleanup_failures_total: cleanupFailures,
      fatal_failures_total: fatalFailures,
      last_failure_age_ms: age(lastFailureAt),
      scratch_available_bytes: scratchAge !== null && scratchAge <= SCRATCH_SAMPLE_MAX_AGE_MS ? scratchBytes : null,
      scratch_sample_age_ms: scratchAge,
      scratch_sample_pending: scratchPending,
      scratch_sample_failures_total: scratchFailures,
      ...(sampleQueue ? {
        queue: {
          status: queueAge !== null && queueAge > QUEUE_SAMPLE_MAX_AGE_MS ? "stale" : queueStatus,
          age_ms: queueAge,
          value: queueStatus === "ok" && queueAge <= QUEUE_SAMPLE_MAX_AGE_MS ? { ...queueValue } : null,
        },
      } : {}),
    };
  }

  function sample() {
    if (scratchPending) return;
    scratchPending = true;
    // At most one statfs in flight. A slow/hung disk sample must not delay
    // heartbeats or enqueue unbounded IO; its previous value expires to null.
    Promise.resolve().then(sampleScratch).then(bytes => {
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("Invalid disk sample");
      scratchBytes = bytes;
      scratchAt = now();
    }).catch(() => {
      scratchBytes = null;
      scratchAt = now();
      scratchFailures += 1;
    }).finally(() => { scratchPending = false; });
  }

  function heartbeat() {
    // Emit observed state before sampling, without waiting for filesystem IO.
    emit(JSON.stringify(snapshot()));
    sample();
    sampleQueueStats();
  }

  function sampleQueueStats() {
    if (!sampleQueue || queuePending) return;
    queuePending = true;
    const controller = new AbortController();
    const beganAt = now();
    let expired = false;
    const fail = () => {
      queueStatus = "error";
      queueValue = null;
      queueAt = now();
    };
    const expire = () => {
      expired = true;
      fail();
      controller.abort();
    };
    const timeout = setTimeout(expire, QUEUE_SAMPLE_TIMEOUT_MS);
    timeout.unref?.();
    cancelQueueSample = () => {
      expired = true;
      clearTimeout(timeout);
      controller.abort();
    };
    // Single-flight even if an adapter ignores abort. The timeout changes only
    // telemetry; no encoder awaits it, and late results cannot restore freshness.
    Promise.resolve().then(() => sampleQueue(controller.signal)).then(value => {
      if (expired) return;
      if (now() - beganAt >= QUEUE_SAMPLE_TIMEOUT_MS) { expire(); return; }
      if (!value || typeof value !== "object" || Object.keys(value).length !== 6 ||
          !QUEUE_COUNTS.every(key => Number.isSafeInteger(value[key]) && value[key] >= 0) ||
          value.depth !== value.runnable + value.delayed + value.leased ||
          value.expired_leases > value.runnable + value.delayed ||
          (value.runnable === 0 ? value.oldest_wait_ms !== null
            : !Number.isSafeInteger(value.oldest_wait_ms) || value.oldest_wait_ms < 0)) {
        throw new Error("Invalid queue aggregate");
      }
      // Whitelist fields; never retain/emit an entire RPC response.
      queueValue = Object.fromEntries([...QUEUE_COUNTS, "oldest_wait_ms"].map(key => [key, value[key]]));
      queueStatus = "ok";
      queueAt = now();
    }).catch(() => {
      if (!expired) fail();
    }).finally(() => {
      clearTimeout(timeout);
      cancelQueueSample = null;
      queuePending = false;
    });
  }

  return {
    snapshot,
    activity: setActivity,
    track(name, operation) {
      return (...args) => {
        setActivity(name);
        return operation(...args);
      };
    },
    start() {
      if (timer !== null) return;
      heartbeat();
      timer = schedule(heartbeat, HEARTBEAT_INTERVAL_MS);
      timer.unref?.();
    },
    beginScan() {
      scanAt = now();
      scanHasFailures = false;
      state = "scanning";
      setActivity("cleanup");
    },
    beginSource() {
      state = "processing";
      setActivity("source");
    },
    beginJob() {
      state = "processing";
      setActivity("source");
    },
    endJob() {
      sourcesChecked += 1;
      state = "waiting";
      setActivity("waiting");
    },
    wait() {
      state = "waiting";
      setActivity("waiting");
    },
    endSource() {
      sourcesChecked += 1;
      state = "scanning";
      setActivity("between_sources");
    },
    failure(kind) {
      if (scanAt !== null) scanHasFailures = true;
      lastFailureAt = now();
      if (kind === "source") sourceFailures += 1;
      if (kind === "cleanup") cleanupFailures += 1;
    },
    endScan() {
      if (scanHasFailures) {
        scansFailed += 1;
        consecutiveScanFailures += 1;
      } else {
        scansSucceeded += 1;
        consecutiveScanFailures = 0;
        lastSuccessfulScanAt = now();
      }
      scanAt = null;
      state = "waiting";
      setActivity("waiting");
    },
    stop(failed = false) {
      if (timer !== null) cancel(timer);
      cancelQueueSample?.();
      timer = null;
      state = failed ? "failed" : "stopped";
      if (failed) {
        fatalFailures += 1;
        lastFailureAt = now();
      }
      setActivity(state);
      emit(JSON.stringify(snapshot()));
    },
  };
}
