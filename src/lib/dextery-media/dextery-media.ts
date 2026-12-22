import { fingerprintVideo, transferVideo, type MultipartVideoState } from "./upload";

export type MediaKind = "video" | "image" | "gif" | "audio" | "document";

export interface Asset {
  id: string;
  project: string;
  kind: MediaKind;
  filename: string;
  contentType: string;
  size: number;
  status: "uploading" | "processing" | "ready" | "published" | "failed";
  partSize: number;
  fingerprint?: string;
  parts?: { partNumber: number }[];
  progress?: { stage: string; percent?: number };
  previewReady?: boolean;
  playbackUrl?: string;
  posterUrl?: string;
  references?: string[];
  metadata?: object;
  error?: string;
}

export interface MediaListFilters { kind?: MediaKind; limit?: number; offset?: number; q?: string }
export interface MediaList { items: Asset[]; total: number }

interface MediaPreview {
  id: string;
  status: string;
  playbackUrl: string;
  posterUrl?: string;
  expiresAt: string;
}

interface UploadOptions {
  resumeId?: string;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  onCreated?: (asset: Asset) => void;
}

const assetId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function assetPath(id: string): string {
  if (!assetId.test(id)) throw new Error("Invalid media asset ID.");
  return `/assets/${id}`;
}

export function createMediaClient(base: string) {
  if (!/^(?:\/[A-Za-z0-9_-]+)+$/.test(base)) throw new Error("Expected a same-origin media proxy pathname.");

  async function request<T>(path: string, body?: object, signal?: AbortSignal, key?: string): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (key !== undefined) headers.set("Idempotency-Key", key);
    const response = await fetch(base + path, {
      headers, mode: "same-origin", credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: signal ?? null, method: body === undefined ? "GET" : "POST",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      throw new Error("Unexpected media proxy redirect.");
    }
    if (!response.ok) {
      const error: unknown = await response.json().catch(() => null);
      const message = error && typeof error === "object" && "error" in error && typeof error.error === "string"
        ? error.error : `Media request failed (${response.status}).`;
      throw new Error(message);
    }
    return response.json() as Promise<T>;
  }

  return {
    async list({ kind, limit, offset, q }: MediaListFilters = {}): Promise<MediaList> {
      const filters = new URLSearchParams();
      if (kind !== undefined) filters.set("kind", kind);
      if (limit !== undefined) filters.set("limit", String(limit));
      if (offset !== undefined) filters.set("offset", String(offset));
      if (q !== undefined) filters.set("q", q);
      return request(`/assets${filters.size ? `?${filters}` : ""}`);
    },
    async get(id: string): Promise<Asset> { return request(assetPath(id)); },
    async preview(id: string): Promise<MediaPreview> { return request(`${assetPath(id)}/preview`); },
    async retry(id: string): Promise<Asset> { return request(`${assetPath(id)}/retry`, {}); },
    async abort(id: string): Promise<Asset> { return request(`${assetPath(id)}/abort`, {}); },
    async upload(file: File, { resumeId, signal, onProgress, onCreated }: UploadOptions = {}): Promise<Asset> {
      signal?.throwIfAborted();
      const fingerprint = await fingerprintVideo(file);
      signal?.throwIfAborted();
      let id = resumeId;
      if (id === undefined) {
        const created = await request<Asset>("/assets", {
          filename: file.name, contentType: file.type, size: file.size, fingerprint,
        }, signal, crypto.randomUUID());
        id = created.id;
        assetPath(id);
        onCreated?.(created);
      }

      const path = assetPath(id);
      let asset: Asset | undefined;
      function remember(next: Asset): MultipartVideoState {
        asset = next;
        // The shared transfer reads multipart state. Keep the full media
        // response, including any non-video processing stages, for the caller.
        // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Drop the cross-kind progress field from the upload adapter.
        const { progress: _progress, ...state } = next;
        return state;
      }

      await transferVideo({
        file, videoId: id, ...(signal ? { signal } : {}),
        onProgress: ({ percentage }) => onProgress?.(percentage),
        proxy: {
          async getState() {
            const current = await request<Asset>(path, undefined, signal);
            if (resumeId !== undefined && !asset && current.fingerprint !== fingerprint) {
              throw new Error("Reselect the same original file to resume this upload.");
            }
            return remember(current);
          },
          async getPartUrl(_id, partNumber) {
            const signed = await request<{ url: string }>(`${path}/parts`, { partNumber }, signal);
            return signed.url;
          },
          async complete() {
            return remember(await request<Asset>(`${path}/complete`, {}, signal));
          },
        },
        async putPart(url, part, _report, partSignal) {
          const target = new URL(url);
          if (target.protocol !== "https:" || target.username || target.password) {
            throw new Error("Invalid signed media upload URL.");
          }
          // Fetch can refuse redirects before sending the original to another
          // host. The transfer reports progress as each part is confirmed.
          const response = await fetch(target, {
            method: "PUT", body: part, credentials: "omit", redirect: "error", signal: partSignal ?? null,
          });
          void response.body?.cancel().catch(() => {});
          if (!response.ok || response.redirected) throw new Error("Media part transfer failed. Reselect the same original to resume.");
        },
      });
      if (!asset) throw new Error("The upload service did not return an asset.");
      return asset;
    },
  };
}
