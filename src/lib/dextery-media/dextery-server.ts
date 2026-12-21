import type { Asset, MediaList, MediaListFilters } from "./dextery-media";

const idPattern = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const assetId = new RegExp(`^${idPattern}$`);
const assetRoute = new RegExp(`^/assets/${idPattern}(?:/(preview|parts|complete|retry|abort))?$`);
const proxyBase = /^(?:\/[A-Za-z0-9_-]+)+$/;
const listKeys = new Set(["kind", "limit", "offset", "q"]);
const maxQuery = 4096;
const maxRequest = 64 * 1024;
const maxResponse = 4 * 1024 * 1024;

class MediaError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function json(value: object, status: number): Response {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function isJson(message: Request | Response): boolean {
  return message.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

async function readJson(message: Request | Response, limit: number): Promise<Record<string, unknown>> {
  if (Number(message.headers.get("Content-Length")) > limit) {
    void message.body?.cancel().catch(() => {});
    throw new MediaError(413, "Media request is too large.");
  }
  const reader = message.body?.getReader();
  if (!reader) throw new Error("Expected a JSON object.");

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw new MediaError(413, "Media request is too large.");
      text += decoder.decode(chunk.value, { stream: true });
    }
    const value: unknown = JSON.parse(text + decoder.decode());
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
    return value as Record<string, unknown>;
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function assetPath(id: string): string {
  if (!assetId.test(id)) throw new Error("Invalid media asset ID.");
  return `/assets/${id}`;
}

function cleanListQuery(params: URLSearchParams): string {
  const filters = new URLSearchParams();
  params.forEach((value, name) => {
    if (!listKeys.has(name) || filters.has(name)) throw new MediaError(400, "Invalid media list filters.");
    filters.set(name, value);
  });
  const query = filters.toString();
  if (query.length > maxQuery) throw new MediaError(414, "Media query is too large.");
  return query ? `?${query}` : "";
}

function validMutation(path: string, action: string | undefined, value: Record<string, unknown>) {
  if (path === "/assets") {
    return Object.keys(value).length === 4 && typeof value.filename === "string" &&
      typeof value.contentType === "string" && typeof value.fingerprint === "string" &&
      typeof value.size === "number" && Number.isSafeInteger(value.size) && value.size > 0;
  }
  if (action === "parts") {
    return Object.keys(value).length === 1 && typeof value.partNumber === "number" &&
      Number.isInteger(value.partNumber) && value.partNumber >= 1 && value.partNumber <= 10_000;
  }
  return Object.keys(value).length === 0;
}

/** Call from the site's authenticated server routes only. */
export function createMediaServer({ origin, token }: { origin: string; token: string }) {
  let target: URL;
  try { target = new URL(origin); }
  catch { throw new Error("Invalid media API origin."); }
  if (target.protocol !== "https:" || (origin !== target.origin && origin !== `${target.origin}/`)) {
    throw new Error("Expected a canonical HTTPS media API origin.");
  }
  if (!/^[\x21-\x7e]{1,1024}$/.test(token)) throw new Error("Invalid media API token.");
  const originHost = target.origin;
  const serializedToken = JSON.stringify(token).slice(1, -1);

  async function upstream<T extends object = Record<string, unknown>>(path: string, body?: object, signal?: AbortSignal, key?: string) {
    const headers = new Headers({ Authorization: `Bearer ${token}`, Accept: "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (key !== undefined) headers.set("Idempotency-Key", key);
    let response: Response;
    let value: Record<string, unknown>;
    try {
      // The request supplies neither the destination nor any forwarded headers.
      response = await fetch(originHost + path, {
        headers, redirect: "error", cache: "no-store", signal: signal ?? null,
        method: body === undefined ? "GET" : "POST",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.redirected || (response.status >= 300 && response.status < 400) || !isJson(response)) {
        void response.body?.cancel().catch(() => {});
        throw new Error("Unexpected media API response.");
      }
      value = await readJson(response, maxResponse);
      if (JSON.stringify(value).includes(serializedToken)) throw new Error("Unexpected media API response.");
    } catch {
      throw new MediaError(502, "Media service temporarily unavailable.");
    }
    if (!response.ok) {
      const error = typeof value.error === "string" ? value.error : "Media request failed.";
      throw new MediaError(response.status, error);
    }
    return { value: value as T, status: response.status };
  }

  async function changePublication(id: string, action: "publish" | "unpublish", reference: string): Promise<Asset> {
    if (!/^[A-Za-z0-9:_./-]{1,200}$/.test(reference)) throw new Error("Invalid media publication reference.");
    return (await upstream<Asset>(`${assetPath(id)}/${action}`, { reference })).value;
  }

  return {
    async proxy(request: Request, base: string): Promise<Response> {
      try {
        const url = new URL(request.url);
        if (!proxyBase.test(base) || !url.pathname.startsWith(`${base}/`)) throw new MediaError(404, "Not found.");
        const path = url.pathname.slice(base.length);
        const route = assetRoute.exec(path);
        if (path !== "/assets" && !route) throw new MediaError(404, "Not found.");

        const action = route?.[1];
        const isList = path === "/assets" && request.method === "GET";
        const method = isList || (route && (!action || action === "preview")) ? "GET" : "POST";
        if (request.method !== method) throw new MediaError(405, "Method not allowed.");
        if (url.search.length > maxQuery + 1) throw new MediaError(414, "Media query is too large.");
        if (!isList && url.search) throw new MediaError(400, "Unexpected media query.");
        if (method === "GET") {
          const query = isList ? cleanListQuery(url.searchParams) : "";
          const result = await upstream(path + query, undefined, request.signal);
          return json(result.value, result.status);
        }

        if (request.headers.get("Origin") !== url.origin) throw new MediaError(403, "Same-origin media request required.");
        if (!isJson(request)) throw new MediaError(415, "Use application/json.");
        const key = path === "/assets" ? request.headers.get("Idempotency-Key") : null;
        if (path === "/assets" && !/^[A-Za-z0-9:_-]{8,128}$/.test(key ?? "")) {
          throw new MediaError(400, "A valid Idempotency-Key is required.");
        }
        let body: Record<string, unknown>;
        try { body = await readJson(request, maxRequest); }
        catch (error) {
          if (error instanceof MediaError) throw error;
          throw new MediaError(400, "Expected a JSON object.");
        }
        if (!validMutation(path, action, body)) throw new MediaError(400, "Invalid media request body.");
        const result = await upstream(path, body, request.signal, key ?? undefined);
        return json(result.value, result.status);
      } catch (error) {
        if (!(error instanceof MediaError)) return json({ error: "Media service temporarily unavailable." }, 502);
        return json({ error: error.message }, error.status);
      }
    },
    async list({ kind, limit, offset, q }: MediaListFilters = {}): Promise<MediaList> {
      const filters = new URLSearchParams();
      if (kind !== undefined) filters.set("kind", kind);
      if (limit !== undefined) filters.set("limit", String(limit));
      if (offset !== undefined) filters.set("offset", String(offset));
      if (q !== undefined) filters.set("q", q);
      return (await upstream<MediaList>(`/assets${cleanListQuery(filters)}`)).value;
    },
    async get(id: string): Promise<Asset> { return (await upstream<Asset>(assetPath(id))).value; },
    async publish(id: string, reference: string): Promise<Asset> { return changePublication(id, "publish", reference); },
    async unpublish(id: string, reference: string): Promise<Asset> { return changePublication(id, "unpublish", reference); },
  };
}
