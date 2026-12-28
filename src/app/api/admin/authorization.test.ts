import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  authorize: vi.fn(), list: vi.fn(), getById: vi.fn(), update: vi.fn(), move: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ requirePortfolioAdmin: mock.authorize }));
vi.mock("@/lib/gallery", () => ({
  listGalleryItems: mock.list, getGalleryItemById: mock.getById, updateGalleryItem: mock.update, moveGalleryItem: mock.move,
  GalleryRequestError: class extends Error { status = 500; },
}));
import { GET as me } from "./me/route";
import { GET as gallery } from "./gallery/route";
import { PATCH as update } from "./gallery/[slug]/route";
import { POST as reorder } from "./gallery/reorder/route";

const request = (path: string, method = "GET", body?: object, origin = "https://site.example") =>
  new Request(`https://site.example/api/admin/${path}`, {
    method, headers: { origin, "content-type": "application/json", authorization: "Bearer caller-token" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const clip = { id: 123, slug: "clip", status: "archived" };
const expectedUpdatedAt = "2026-12-27T10:12:00.123456+00:00";

beforeEach(() => {
  vi.clearAllMocks();
  mock.authorize.mockResolvedValue(null);
  mock.list.mockResolvedValue([]);
  mock.getById.mockResolvedValue(null);
  mock.update.mockResolvedValue([clip]);
  mock.move.mockResolvedValue([]);
});

describe("all gallery entry points retain the common server access guard", () => {
  it("distinguishes an unavailable gallery from an empty gallery", async () => {
    mock.list.mockResolvedValueOnce(null);
    const unavailable = await gallery(request("gallery"));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toHaveProperty("error");
    const empty = await gallery(request("gallery"));
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ items: [] });
  });
  it.each([401, 403])("returns the central guard's %s before reading or changing metadata/order", async status => {
    mock.authorize.mockImplementation(async () => Response.json({ error: "Denied" }, { status }));
    const requests = [
      request("me"), request("gallery"), request("gallery?id=123"),
      request("gallery/clip", "PATCH", { title: "Changed" }),
      request("gallery/reorder", "POST", { slug: "clip", direction: "up" }),
    ];
    const results = [
      await me(requests[0]), await gallery(requests[1]), await gallery(requests[2]),
      await update(requests[3], { params: Promise.resolve({ slug: "clip" }) }),
      await reorder(requests[4]),
    ];
    expect(results.map(response => response.status)).toEqual(Array(requests.length).fill(status));
    expect(mock.authorize.mock.calls.map(([value]) => value)).toEqual(requests);
    expect(mock.list).not.toHaveBeenCalled();
    expect(mock.getById).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.move).not.toHaveBeenCalled();
  });
  it("retains same-origin checks before mutation authorization", async () => {
    expect((await update(request("gallery/clip", "PATCH", { title: "Changed" }, "https://other.example"), { params: Promise.resolve({ slug: "clip" }) })).status).toBe(403);
    expect((await reorder(request("gallery/reorder", "POST", { slug: "clip", direction: "up" }, "https://other.example"))).status).toBe(403);
    expect(mock.authorize).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.move).not.toHaveBeenCalled();
  });
  it("does not accept worker-controlled visibility or destructive/master fields", async () => {
    expect((await update(request("gallery/clip", "PATCH", { status: "processing" }), { params: Promise.resolve({ slug: "clip" }) })).status).toBe(400);
    expect((await update(request("gallery/clip", "PATCH", { extension: "mov", storage_path: "replacement" }), { params: Promise.resolve({ slug: "clip" }) })).status).toBe(400);
    expect(mock.update).not.toHaveBeenCalled();
  });
  it("updates only supported metadata/visibility fields after authorization", async () => {
    const response = await update(request("gallery/clip", "PATCH", { title: "  Clip  ", status: "archived", extension: "mov", width: 10 }), { params: Promise.resolve({ slug: "clip" }) });
    expect(response.status).toBe(200);
    expect(mock.update).toHaveBeenCalledExactlyOnceWith("clip", { title: "Clip", status: "archived" }, undefined, undefined);
    expect(await response.json()).toEqual({ item: clip });
  });
  it.each([undefined, 123])("reports a conditional mismatch without retrying (ID %s)", async expectedId => {
    mock.update.mockResolvedValueOnce([]);
    const response = await update(request("gallery/clip", "PATCH", { status: "published", expectedUpdatedAt, expectedId }), { params: Promise.resolve({ slug: "clip" }) });
    expect(response.status).toBe(412);
    expect(mock.update).toHaveBeenCalledExactlyOnceWith("clip", { status: "published" }, expectedUpdatedAt, expectedId);
  });
  it.each([null, "123", -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1])("rejects invalid PATCH identity %s", async expectedId => {
    const response = await update(request("gallery/clip", "PATCH", { title: "Changed", expectedUpdatedAt, expectedId }), { params: Promise.resolve({ slug: "clip" }) });
    expect(response.status).toBe(400);
    expect(mock.update).not.toHaveBeenCalled();
  });
  it("requires a version when supplying a PATCH identity", async () => {
    const response = await update(request("gallery/clip", "PATCH", { title: "Changed", expectedId: 123 }), { params: Promise.resolve({ slug: "clip" }) });
    expect(response.status).toBe(400);
    expect(mock.update).not.toHaveBeenCalled();
  });
  it("reports a failed conditional write as a save error", async () => {
    mock.update.mockRejectedValueOnce(new Error("Connection lost"));
    const response = await update(request("gallery/clip", "PATCH", { title: "Changed", expectedUpdatedAt, expectedId: 123 }), { params: Promise.resolve({ slug: "clip" }) });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Could not save changes." });
    expect(mock.update).toHaveBeenCalledTimes(1);
  });
});

describe("authoritative gallery lookup", () => {
  it("returns the single row by ID without consulting the list", async () => {
    mock.getById.mockResolvedValueOnce(clip);
    const response = await gallery(request("gallery?id=123"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ item: clip });
    expect(mock.getById).toHaveBeenCalledExactlyOnceWith(123);
    expect(mock.list).not.toHaveBeenCalled();
  });
  it("distinguishes an absent row from a failed lookup", async () => {
    const absent = await gallery(request("gallery?id=123"));
    expect(absent.status).toBe(200);
    expect(await absent.json()).toEqual({ item: null });

    mock.getById.mockRejectedValueOnce(new Error("Connection lost"));
    const unavailable = await gallery(request("gallery?id=123"));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toHaveProperty("error");
  });
  it.each(["", "0", "-1", "1.5", "1e2", "0x12", "%201", "9007199254740992", "123&id=124"])("rejects invalid lookup identity %s", async id => {
    const response = await gallery(request(`gallery?id=${id}`));
    expect(response.status).toBe(400);
    expect(mock.getById).not.toHaveBeenCalled();
    expect(mock.list).not.toHaveBeenCalled();
  });
});
