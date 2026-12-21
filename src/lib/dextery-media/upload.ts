/**
 * Shared browser upload contract. Sites own authorization, creation/idempotency,
 * file selection, and durable journals. Adapt proxy callbacks to the site's
 * authenticated API; only authorized part URLs reach this token-free client.
 * Completion sends no ETags: the service lists uploaded parts server-side.
 * Anya vendors this file byte-for-byte for independent builds.
 */
export interface VideoFileIdentity { name: string; size: number; type: string; lastModified: number }
export interface VideoProcessingProgress {
  stage: "queued" | "checking" | "inspecting" | "encoding" | "poster" | "saving" | "retrying" | "ready";
  percent?: number;
  height?: number;
}
const stageLabels: Record<VideoProcessingProgress["stage"], string> = {
  queued: "Queued", checking: "Checking original", inspecting: "Reading video",
  encoding: "Encoding video", poster: "Making poster", saving: "Saving playback",
  retrying: "Retry queued", ready: "Playback ready",
};

/** Forward only known telemetry. An older worker or unknown stage can still play. */
export function parseProcessingProgress(value: unknown): VideoProcessingProgress | undefined {
  if (!value || typeof value !== "object" || !("stage" in value) ||
      typeof value.stage !== "string" || !Object.hasOwn(stageLabels, value.stage)) return;
  const progress: VideoProcessingProgress = { stage: value.stage as VideoProcessingProgress["stage"] };
  if ("percent" in value && typeof value.percent === "number" && Number.isInteger(value.percent) &&
      value.percent >= 0 && value.percent <= 100) progress.percent = value.percent;
  if (progress.stage === "encoding" && "height" in value && typeof value.height === "number" &&
      Number.isSafeInteger(value.height) && value.height > 0) progress.height = value.height;
  return progress;
}

export function processingLabel(progress?: VideoProcessingProgress): string {
  if (!progress) return "Processing video";
  if (progress.stage === "encoding" && progress.height) return `Encoding ${progress.height}p`;
  return stageLabels[progress.stage];
}
/** Identity is scoped to the authenticated project and media kind. Status
 * concerns processing; an early preview does not authorize publication. */
export interface MediaAssetState {
  project: string;
  kind: "image" | "video" | "audio" | "document";
  id: string;
  status: "uploading" | "processing" | "ready" | "published" | "failed";
}

export interface MultipartVideoState extends Pick<MediaAssetState, "id" | "status"> {
  previewReady?: boolean;
  size?: number;
  partSize?: number;
  parts?: { partNumber: number; etag?: string }[];
  progress?: VideoProcessingProgress;
  playbackUrl?: string;
  posterUrl?: string;
  error?: string;
}
export function videoAvailability(state: Pick<MultipartVideoState, "status" | "previewReady">) {
  if (state.status === "ready" || state.status === "published") return "full";
  if (state.status === "processing" && state.previewReady === true) return "limited";
  return "none";
}
export interface VideoUploadProxy {
  getState: (id: string, signal?: AbortSignal) => Promise<MultipartVideoState>;
  getPartUrl: (id: string, partNumber: number, signal?: AbortSignal) => Promise<string>;
  complete: (id: string, signal?: AbortSignal) => Promise<MultipartVideoState | void>;
}
export interface VideoUploadProgress {
  loadedBytes: number; totalBytes: number; percentage: number;
  completedParts: number; totalParts: number; partNumber?: number; label: string;
}
export type PutVideoPart = (url: string, part: Blob, onProgress: (fraction: number) => void, signal?: AbortSignal) => Promise<void>;
/** One local summary per transfer call; never includes file metadata, IDs, URLs, or raw errors. */
export type VideoUploadMeasurement = Readonly<{
  durationMs: number;
  outcome: "completed" | "already-complete" | "unconfirmed" | "error" | "aborted";
  resumedParts: number;
  retries: number;
  completion: "not-attempted" | "confirmed" | "recovered" | "uncertain";
}>;
export interface VideoTransferOptions {
  file: Blob;
  videoId: string;
  proxy: VideoUploadProxy;
  signal?: AbortSignal;
  onProgress?: (progress: VideoUploadProgress) => void;
  putPart?: PutVideoPart;
  partAttempts?: number;
  /** Opt-in only. Exceptions/rejected promises cannot fail a transfer. Nothing is transmitted. */
  onMeasurement?: (measurement: VideoUploadMeasurement) => void | Promise<void>;
}

export const videoFileIdentity = (file: VideoFileIdentity): VideoFileIdentity =>
  ({ name: file.name, size: file.size, type: file.type, lastModified: file.lastModified });
export const sameVideoFile = (first: VideoFileIdentity, second: VideoFileIdentity): boolean =>
  first.name === second.name && first.size === second.size && first.type === second.type && first.lastModified === second.lastModified;

/** Sampled identity, not a full-file checksum. Both samples and metadata must match on resume. */
export async function fingerprintVideo(file: Blob & VideoFileIdentity): Promise<string> {
  const sampleSize = 64 * 1024;
  const metadata = new TextEncoder().encode(JSON.stringify(videoFileIdentity(file)));
  const first = new Uint8Array(await file.slice(0, sampleSize).arrayBuffer());
  const last = new Uint8Array(await file.slice(Math.max(sampleSize, file.size - sampleSize)).arrayBuffer());
  const bytes = new Uint8Array(metadata.length + first.length + last.length);
  bytes.set(metadata); bytes.set(first, metadata.length); bytes.set(last, metadata.length + first.length);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return `sha256:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function assertActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("The video transfer was stopped.", "AbortError");
}

/** Resumes from server-confirmed parts and retries each failed part with a fresh authorized URL. */
export async function transferVideo(options: VideoTransferOptions): Promise<MultipartVideoState> {
  const { file, videoId, proxy, signal, onProgress, onMeasurement } = options;
  let started: number | undefined;
  try { if (onMeasurement) started = performance.now(); } catch { /* Measurement is optional. */ }
  let outcome: VideoUploadMeasurement["outcome"] = "error";
  let completion: VideoUploadMeasurement["completion"] = "not-attempted";
  let resumedParts = 0, retries = 0;
  try {
    assertActive(signal);
    const state = await proxy.getState(videoId, signal);
    assertActive(signal);
    if (state.id !== videoId) throw new Error("The upload service returned a different video.");
    if (state.status === "failed") throw new Error(state.error || "The original video could not be processed.");
    if (state.status !== "uploading") { outcome = "already-complete"; return state; }
    const partSize = state.partSize;
    if (!partSize || !Number.isSafeInteger(partSize) || partSize <= 0 || !file.size) throw new Error("The upload service returned an invalid part size.");
    const totalParts = Math.ceil(file.size / partSize);
    if (totalParts > 10_000) throw new Error("This original requires too many upload parts.");
    const completed = new Set((state.parts || []).map((part) => part.partNumber));
    if ([...completed].some((part) => !Number.isInteger(part) || part < 1 || part > totalParts)) throw new Error("The upload service returned invalid completed parts.");
    resumedParts = completed.size;
    const partBytes = (part: number) => Math.min(partSize, file.size - (part - 1) * partSize);
    let completedBytes = [...completed].reduce((sum, part) => sum + partBytes(part), 0);
    const report = (partNumber?: number, extra = 0) => onProgress?.({
      loadedBytes: Math.min(file.size, completedBytes + extra), totalBytes: file.size,
      percentage: Math.round(Math.min(file.size, completedBytes + extra) / file.size * 100),
      completedParts: completed.size, totalParts, partNumber,
      label: partNumber ? `Uploading part ${partNumber}/${totalParts}` : "Confirming upload",
    });
    const attempts = Math.max(1, Math.min(10, Math.floor(options.partAttempts || 3)));
    for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
      if (completed.has(partNumber)) continue;
      const part = file.slice((partNumber - 1) * partSize, Math.min(file.size, partNumber * partSize));
      let failure: unknown;
      for (let attempt = 0; attempt < attempts; attempt++) {
        assertActive(signal);
        if (attempt > 0) retries++;
        report(partNumber);
        try {
          const url = await proxy.getPartUrl(videoId, partNumber, signal);
          assertActive(signal);
          await (options.putPart || putVideoPart)(url, part, (fraction) => report(partNumber, Math.max(0, Math.min(1, fraction)) * part.size), signal);
          failure = undefined; break;
        } catch (error) { assertActive(signal); failure = error; }
      }
      if (failure) throw failure;
      completed.add(partNumber); completedBytes += part.size;
    }
    report(); // All parts confirmed; completion queues server-side work.
    assertActive(signal);
    let result: MultipartVideoState | void;
    completion = "uncertain";
    try { result = await proxy.complete(videoId, signal); }
    catch (error) {
      assertActive(signal);
      // A lost completion response is checked, not blindly retried.
      try {
        const recovered = await proxy.getState(videoId, signal);
        if (recovered.id === videoId && recovered.status !== "uploading") {
          completion = "recovered";
          outcome = recovered.status === "failed" ? "error" : "completed";
          return recovered;
        }
      }
      catch { /* Preserve the completion error when its state cannot be confirmed. */ }
      throw error;
    }
    assertActive(signal);
    const finalState = result || await proxy.getState(videoId, signal);
    if (finalState.id !== videoId) throw new Error("The upload service returned a different video.");
    if (finalState.status !== "uploading") completion = "confirmed";
    outcome = finalState.status === "uploading" ? "unconfirmed" : finalState.status === "failed" ? "error" : "completed";
    return finalState;
  } catch (error) {
    outcome = signal?.aborted || (error instanceof DOMException && error.name === "AbortError") ? "aborted" : "error";
    throw error;
  } finally {
    try {
      const durationMs = started === undefined ? NaN : performance.now() - started;
      if (Number.isFinite(durationMs) && durationMs >= 0) {
        void Promise.resolve(onMeasurement?.({ durationMs, outcome, resumedParts, retries, completion })).catch(() => {});
      }
    } catch { /* Observers must never change upload/completion semantics. */ }
  }
}

/** Browser default; tests or other runtimes can inject their own direct-PUT transport. */
export const putVideoPart: PutVideoPart = (url, part, onProgress, signal) => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest();
  const abort = () => xhr.abort();
  if (signal?.aborted) { reject(new DOMException("The video transfer was stopped.", "AbortError")); return; }
  signal?.addEventListener("abort", abort, { once: true });
  xhr.addEventListener("loadend", () => signal?.removeEventListener("abort", abort));
  xhr.open("PUT", url); xhr.timeout = 10 * 60 * 1000;
  xhr.upload.addEventListener("progress", (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); });
  xhr.addEventListener("load", () => {
    if (xhr.status < 200 || xhr.status >= 300) { reject(new Error("Video part transfer failed. Reselect the same original to resume.")); return; }
    resolve();
  });
  xhr.addEventListener("error", () => reject(new Error("Video transfer lost its connection. Reselect the same original to resume.")));
  xhr.addEventListener("timeout", () => reject(new Error("Video transfer timed out. Reselect the same original to resume.")));
  xhr.addEventListener("abort", () => reject(new DOMException("The video transfer was stopped.", "AbortError")));
  xhr.send(part);
});
