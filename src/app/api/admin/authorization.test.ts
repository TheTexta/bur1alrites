import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  authorize: vi.fn(), list: vi.fn(), update: vi.fn(), move: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ requirePortfolioAdmin: mock.authorize }));
vi.mock("@/lib/gallery", () => ({
  listGalleryItems: mock.list, updateGalleryItem: mock.update, moveGalleryItem: mock.move,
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
beforeEach(() => {
  vi.clearAllMocks();
  mock.authorize.mockResolvedValue(null);
  mock.list.mockResolvedValue([]);
  mock.update.mockResolvedValue([{ slug: "clip", status: "archived" }]);
  mock.move.mockResolvedValue([]);
});

describe("all gallery entry points retain the common server access guard", () => {
  it.each([401, 403])("returns the central guard's %s before reading or changing metadata/order", async status => {
    mock.authorize.mockImplementation(async () => Response.json({ error: "Denied" }, { status }));
    const requests = [
      request("me"), request("gallery"),
      request("gallery/clip", "PATCH", { title: "Changed" }),
      request("gallery/reorder", "POST", { slug: "clip", direction: "up" }),
    ];
    const results = [
      await me(requests[0]), await gallery(requests[1]),
      await update(requests[2], { params: Promise.resolve({ slug: "clip" }) }),
      await reorder(requests[3]),
    ];
    expect(results.map(response => response.status)).toEqual(Array(4).fill(status));
    expect(mock.authorize.mock.calls.map(([value]) => value)).toEqual(requests);
    expect(mock.list).not.toHaveBeenCalled();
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
    expect(mock.update).toHaveBeenCalledExactlyOnceWith("clip", { title: "Clip", status: "archived" });
  });
});
