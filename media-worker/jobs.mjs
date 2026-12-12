import { performance } from "node:perf_hooks";

export const JOB_POLL_MS = 5_000;
export const JOB_LEASE_MS = 120_000;
export const JOB_RENEW_MS = 30_000;

// The request adapter is service-role authenticated by worker.mjs. No response
// body, URL, token or job identity is included in new diagnostics/metrics.
export function createJobClient(request) {
  async function rpc(name, body = {}, signal = AbortSignal.timeout(10_000)) {
    try {
      const response = await request(`rpc/${name}`, {
        method: "POST", body: JSON.stringify(body), signal,
      });
      if (!response.ok) throw new Error();
      return await response.json();
    } catch {
      throw new Error("HLS job service request failed.");
    }
  }
  return {
    async claim() {
      const rows = await rpc("claim_gallery_processing");
      if (!Array.isArray(rows) || rows.length > 1) throw new Error("Invalid HLS job claim response.");
      return rows[0] ?? null;
    },
    renew: job => rpc("renew_gallery_processing", { job_id: job.gallery_id, token: job.lease_token }),
    finish: (job, succeeded) => rpc("finish_gallery_processing", { job_id: job.gallery_id, token: job.lease_token, succeeded }),
    exclusions: () => rpc("gallery_processing_scan_exclusions"),
    stats: signal => rpc("gallery_processing_queue_stats", {}, signal),
  };
}

// Exactly one in-process job at a time. Leases are recovery bookkeeping, NOT
// fencing for stable R2 manifests or compatibility with a second/legacy encoder.
export function createJobRunner({
  client, headObject, processSource, updateCatalogStatus, monitor, logFailure,
  sourcePrefix = "portfolio-images", now = () => performance.now(),
  schedule = setInterval, cancel = clearInterval,
}) {
  return async function runJob() {
    monitor.activity("queue_claim");
    const claimedAt = now();
    const job = await client.claim();
    if (!job) { monitor.wait(); return false; }
    if (!Number.isSafeInteger(job.gallery_id) || job.gallery_id <= 0 ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(job.slug) ||
        !["mov", "mp4"].includes(job.extension) ||
        !/^[0-9a-f-]{36}$/i.test(job.upload_session_id) ||
        !/^[0-9a-f-]{36}$/i.test(job.lease_token)) throw new Error("Invalid HLS job identity.");

    let deadline = claimedAt + JOB_LEASE_MS;
    let lost = false;
    let renewing = false;
    let stopped = false;
    let failed = false;
    let processingStarted = false;
    const assertActive = () => {
      if (lost || now() >= deadline) {
        lost = true;
        throw new Error("HLS job lease is no longer confirmed.");
      }
    };
    const timer = schedule(() => {
      if (renewing || lost || stopped) return;
      renewing = true;
      const renewedAt = now();
      Promise.resolve().then(() => client.renew(job)).then(ok => {
        if (ok !== true) lost = true;
        else if (!lost && !stopped) deadline = renewedAt + JOB_LEASE_MS;
      }).catch(() => { lost = true; }).finally(() => { renewing = false; });
      // Renewal never changes activity: a stuck encode must keep its real age.
    }, JOB_RENEW_MS);
    timer.unref?.();
    monitor.beginJob();
    try {
      assertActive();
      if (job.status !== "archived") {
        monitor.activity("metadata");
        const key = `${sourcePrefix}/${job.slug}.${job.extension}`;
        const source = await headObject(key);
        if (!source || source.Metadata?.["upload-session-id"] !== job.upload_session_id ||
            !Number.isSafeInteger(source.ContentLength) || source.ContentLength <= 0 ||
            source.ContentType !== (job.extension === "mov" ? "video/quicktime" : "video/mp4")) {
          throw new Error("HLS job source verification failed.");
        }
        processingStarted = true;
        await processSource({
          ...source, Key: key, name: key, metadata: { size: source.ContentLength },
        }, { assertActive, expectedSource: source });
      }
    } catch {
      failed = true;
      if (!processingStarted && job.status !== "archived") {
        try {
          assertActive();
          await updateCatalogStatus(job.slug, "failed", "Could not verify promoted source.");
        } catch { /* No catalogue mutation after lease loss; retry remains durable. */ }
      }
      monitor.failure("source");
      logFailure();
    } finally {
      stopped = true;
      cancel(timer);
    }
    if (lost && !failed) {
      monitor.failure("source");
      logFailure();
    }
    try {
      // A lost lease is never revived/released by an obsolete token. The same
      // single process will retry after expiry, once its old work has stopped.
      if (!lost) {
        assertActive();
        monitor.activity("queue_finish");
        if (await client.finish(job, !failed) !== true) throw new Error("HLS job completion was not confirmed.");
      }
    } finally {
      monitor.endJob();
    }
    return true;
  };
}

// One serialized scheduling step, separately testable without starting a worker.
// Scans remain due every pollIntervalMs after the last completed scan; they run
// between jobs, never in parallel with an encoder. Polling does not list R2.
export function createJobLoop({ runJob, runScan, sleep, now = () => performance.now() }, pollIntervalMs) {
  let nextScanAt = now() + pollIntervalMs;
  return async function step() {
    if (now() >= nextScanAt) {
      await runScan();
      nextScanAt = now() + pollIntervalMs;
    }
    if (!(await runJob())) await sleep(Math.max(0, Math.min(JOB_POLL_MS, nextScanAt - now())));
  };
}
