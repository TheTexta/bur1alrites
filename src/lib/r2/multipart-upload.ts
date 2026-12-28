type PreparedUpload = { session: string; partSize: number; partCount: number };
type JsonRequest = <T>(input: RequestInfo | URL, init?: RequestInit) => Promise<T>;

export class UploadPartError extends Error {
  constructor(message: string, readonly reason: "interrupted" | "missing-etag" | number) {
    super(message);
  }
}

export function abortableDelay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function uploadMultipart(file: File, prepared: PreparedUpload, request: JsonRequest, progress: (percent: number) => void, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const stop = new AbortController();
  const cancel = () => stop.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  let nextPart = 1;
  const transferred = new Map<number, number>();
  const active = new Set<XMLHttpRequest>();
  stop.signal.addEventListener("abort", () => {
    for (const xhr of active) xhr.abort();
  }, { once: true });
  const report = () => {
    if (!stop.signal.aborted) progress(Math.round([...transferred.values()].reduce((sum, bytes) => sum + bytes, 0) / file.size * 100));
  };
  async function transfer(partNumber: number) {
    const start = (partNumber - 1) * prepared.partSize;
    const blob = file.slice(start, Math.min(start + prepared.partSize, file.size));
    for (let attempt = 0; attempt < 5; attempt++) {
      stop.signal.throwIfAborted();
      try {
        const result = await request<{ parts: { partNumber: number; url: string }[] }>("/api/admin/upload", {
          method: "PATCH", headers: { "content-type": "application/json" },
          body: JSON.stringify({ session: prepared.session, partNumbers: [partNumber] }),
          signal: stop.signal,
        });
        stop.signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("PUT", result.parts[0].url);
          xhr.timeout = 15 * 60 * 1000;
          const finish = () => {
            active.delete(xhr);
            xhr.onload = xhr.onerror = xhr.ontimeout = xhr.onabort = null;
            xhr.upload.onprogress = null;
          };
          xhr.upload.onprogress = event => { transferred.set(partNumber, event.loaded); report(); };
          xhr.onload = () => {
            finish();
            if (xhr.status < 200 || xhr.status >= 300) {
              reject(new UploadPartError(`The upload failed (HTTP ${xhr.status}).`, xhr.status));
            } else if (!xhr.getResponseHeader("ETag")) {
              reject(new UploadPartError("The browser couldn’t verify an uploaded part.", "missing-etag"));
            } else resolve();
          };
          const disconnected = () => {
            finish();
            reject(stop.signal.aborted ? stop.signal.reason : new UploadPartError("The upload connection was interrupted.", "interrupted"));
          };
          xhr.onerror = disconnected;
          xhr.ontimeout = disconnected;
          xhr.onabort = disconnected;
          active.add(xhr);
          try { xhr.send(blob); }
          catch (error) { finish(); reject(error); }
        });
        transferred.set(partNumber, blob.size);
        report();
        return;
      } catch (error) {
        transferred.set(partNumber, 0);
        report();
        if (attempt === 4 || stop.signal.aborted || error instanceof Error && error.name === "AdminSessionExpiredError") throw error;
        await abortableDelay([1000, 3000, 5000, 10000][attempt], stop.signal);
      }
    }
  }
  const workers = Array.from({ length: Math.min(3, prepared.partCount) }, async () => {
    try {
      while (!stop.signal.aborted && nextPart <= prepared.partCount) await transfer(nextPart++);
    } catch (error) {
      stop.abort(error);
    }
  });
  try {
    await Promise.all(workers);
    stop.signal.throwIfAborted();
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
