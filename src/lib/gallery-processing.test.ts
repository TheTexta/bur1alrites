import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./supabase/config", () => ({ getSupabaseUrl: () => "https://database.invalid" }));
import { enqueueGalleryProcessing, getGalleryItemById, listGalleryItems, updateGalleryItem } from "./gallery";

const sessionId = "532ac2d1-854d-42f8-a557-95541b410e33";
const adminColumns = [
  "id", "slug", "extension", "width", "height", "title", "client", "type", "year",
  "status", "sort_order", "processing_error", "created_at", "updated_at",
];
const request = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", request);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fictional-service-key");
  vi.stubEnv("HLS_JOBS_ENABLED", "");
  request.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("conditions a visibility update on the exact ID, slug, version and eligible status", async () => {
  const version = "2026-12-27T10:12:00.123456+00:00";
  request.mockResolvedValueOnce(Response.json([]));
  await updateGalleryItem("clip", { status: "archived" }, version, 123);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0];
  const query = new URL(url).searchParams;
  expect(query.get("select")?.split(",")).toEqual(adminColumns);
  expect(query.get("id")).toBe("eq.123");
  expect(query.get("slug")).toBe("eq.clip");
  expect(query.get("updated_at")).toBe(`eq.${version}`);
  expect(query.get("status")).toBe("in.(published,archived)");
  expect(init.method).toBe("PATCH");
  expect(JSON.parse(init.body)).toEqual({ status: "archived" });
});

describe("admin gallery reads", () => {
  it("includes the ID and version in the admin list", async () => {
    request.mockResolvedValueOnce(Response.json([]));
    await listGalleryItems();
    const query = new URL(request.mock.calls[0][0]).searchParams;
    expect(query.get("select")?.split(",")).toEqual(adminColumns);
  });

  it("queries one row with the editor's columns, including an archived clip", async () => {
    const row = { id: 123, slug: "clip", status: "archived", updated_at: "2026-12-27T10:12:00.123456+00:00" };
    request.mockResolvedValueOnce(Response.json([row]));
    await expect(getGalleryItemById(123)).resolves.toEqual(row);
    expect(request).toHaveBeenCalledTimes(1);
    const [requestUrl, init] = request.mock.calls[0];
    const url = new URL(requestUrl);
    expect(url.pathname).toBe("/rest/v1/gallery_items");
    expect(url.searchParams.get("id")).toBe("eq.123");
    expect(url.searchParams.get("limit")).toBe("1");
    expect(url.searchParams.has("slug")).toBe(false);
    expect(url.searchParams.has("status")).toBe(false);
    expect(url.searchParams.get("select")?.split(",")).toEqual(adminColumns);
    expect(init.cache).toBe("no-store");
  });

  it("confirms absence only when the ID query succeeds with no row", async () => {
    request.mockResolvedValueOnce(Response.json([]));
    await expect(getGalleryItemById(123)).resolves.toBeNull();
    request.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(getGalleryItemById(123)).rejects.toMatchObject({ status: 404 });
    request.mockResolvedValueOnce(Response.json([{ id: 124, slug: "clip" }]));
    await expect(getGalleryItemById(123)).rejects.toThrow();
    request.mockResolvedValueOnce(Response.json({ error: "Unexpected response" }));
    await expect(getGalleryItemById(123)).rejects.toThrow();
  });
});

describe("service-only processing enqueue rollout", () => {
  it.each(["", "false", "1", "TRUE"])("does not call a new RPC with mode %s", async mode => {
    vi.stubEnv("HLS_JOBS_ENABLED", mode);
    await enqueueGalleryProcessing(sessionId);
    expect(request).not.toHaveBeenCalled();
  });
  it("enqueues the stable upload identity using the existing service-role adapter", async () => {
    vi.stubEnv("HLS_JOBS_ENABLED", "true");
    await enqueueGalleryProcessing(sessionId);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "https://database.invalid/rest/v1/rpc/enqueue_gallery_processing",
      expect.objectContaining({
        method: "POST", body: JSON.stringify({ session_id: sessionId }),
        headers: expect.objectContaining({ Authorization: "Bearer fictional-service-key" }),
      }),
    );
  });
  it("does not acknowledge a missing or failed enqueue", async () => {
    vi.stubEnv("HLS_JOBS_ENABLED", "true");
    request.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(enqueueGalleryProcessing(sessionId)).rejects.toMatchObject({ status: 404 });
  });
});
