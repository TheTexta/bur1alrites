import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ authorize: vi.fn(), inspect: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ requirePortfolioAdmin: mock.authorize }));
vi.mock("@/lib/media-library-server", () => ({ inspectMedia: mock.inspect, removeUnusedMedia: mock.remove }));
import { DELETE, GET } from "./route";

const request = (method: string, origin: string | null = "https://site.example") => new Request("https://site.example/api/admin/media", {
  method, headers: { ...(origin ? { origin } : {}), "content-type": "application/json" },
  ...(method === "DELETE" ? { body: JSON.stringify({ id: "fixture", token: "fixture", confirmation: "DELETE fixture.mov" }) } : {}),
});
beforeEach(() => {
  vi.clearAllMocks(); mock.authorize.mockResolvedValue(null);
  mock.inspect.mockResolvedValue({ entries: [], deletionEnabled: false });
  mock.remove.mockResolvedValue({ removed: true });
});
describe("media access and response safety", () => {
  it.each([401, 403])("requires the existing site-specific guard (%s) before reads or deletion", async status => {
    mock.authorize.mockResolvedValue(Response.json({ error: "Denied" }, { status }));
    expect((await GET(request("GET"))).status).toBe(status);
    expect((await DELETE(request("DELETE"))).status).toBe(status);
    expect(mock.inspect).not.toHaveBeenCalled(); expect(mock.remove).not.toHaveBeenCalled();
  });
  it.each([null, "https://other.example", "null"])("requires an explicit same-origin deletion request: %s", async origin => {
    expect((await DELETE(request("DELETE", origin))).status).toBe(403);
    expect(mock.authorize).not.toHaveBeenCalled(); expect(mock.remove).not.toHaveBeenCalled();
  });
  it("returns uncached inventory and deletion acknowledgement", async () => {
    const response = await GET(request("GET"));
    expect(await response.json()).toEqual({ entries: [], deletionEnabled: false });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await DELETE(request("DELETE"))).status).toBe(200);
    expect(mock.remove).toHaveBeenCalledExactlyOnceWith({ id: "fixture", token: "fixture", confirmation: "DELETE fixture.mov" });
  });
  it("fails closed and never leaks SDK secrets or signed review payloads", async () => {
    mock.inspect.mockRejectedValue(new Error("private-secret fixture"));
    mock.remove.mockRejectedValue(new Error("private-secret fixture"));
    const inventory = await GET(request("GET"));
    const removal = await DELETE(request("DELETE"));
    expect(inventory.status).toBe(503); expect(removal.status).toBe(409);
    expect(await inventory.text()).not.toContain("private-secret");
    expect(await removal.text()).not.toContain("private-secret");
  });
});
