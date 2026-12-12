import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/supabase/browser", () => ({ getSupabaseBrowserClient: () => ({ auth: { getSession: mock.session } }) }));
import { AdminSessionExpiredError, requestAdminJson } from "./admin-api";

beforeEach(() => {
  mock.session.mockResolvedValue({ data: { session: { access_token: "caller-token" } } });
});
afterEach(() => vi.unstubAllGlobals());

describe("CMS authenticated API client", () => {
  it("sends the current user JWT, never a caller-supplied authorization header", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    await requestAdminJson("/api/admin/me", { headers: { authorization: "Bearer injected" } });
    expect(new Headers(fetch.mock.calls[0][1].headers).get("authorization")).toBe("Bearer caller-token");
  });
  it("does not send requests after the local session is missing", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    mock.session.mockResolvedValue({ data: { session: null } });
    await expect(requestAdminJson("/api/admin/gallery")).rejects.toBeInstanceOf(AdminSessionExpiredError);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("distinguishes server-verified expiry from forbidden access and actionable operation errors", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: "expired" }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: "Not a project member." }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ error: "Clip slug already exists." }, { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    await expect(requestAdminJson("/api/admin/gallery")).rejects.toBeInstanceOf(AdminSessionExpiredError);
    await expect(requestAdminJson("/api/admin/gallery")).rejects.toThrow("Not a project member.");
    await expect(requestAdminJson("/api/admin/upload")).rejects.toThrow("Clip slug already exists.");
  });
});
