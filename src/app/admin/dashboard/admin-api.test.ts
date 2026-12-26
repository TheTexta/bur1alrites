import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/supabase/browser", () => ({ getSupabaseBrowserClient: () => ({ auth: { getSession: mock.session } }) }));
import { AdminRequestError, AdminSessionExpiredError, requestAdminJson } from "./admin-api";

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
    await expect(requestAdminJson("/api/admin/upload")).rejects.toEqual(new AdminRequestError("Clip slug already exists.", 409));
  });
  it("does not send a request cancelled while looking up the session", async () => {
    const session = Promise.withResolvers<{ data: { session: { access_token: string } } }>();
    mock.session.mockReturnValueOnce(session.promise);
    const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    const request = requestAdminJson("/api/admin/upload", { method: "POST", signal: controller.signal });
    const cancelled = expect(request).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    session.resolve({ data: { session: { access_token: "caller-token" } } });
    await cancelled;
    expect(fetch).not.toHaveBeenCalled();
  });
  it("checks ownership after auth without passing a cancellation signal to an admitted PUT", async () => {
    const session = Promise.withResolvers<{ data: { session: { access_token: string } } }>();
    mock.session.mockReturnValueOnce(session.promise);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ item: { slug: "clip" } }));
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    const init = { method: "PUT" };
    const request = requestAdminJson("/api/admin/upload", init, () => controller.signal.throwIfAborted());
    const cancelled = expect(request).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    session.resolve({ data: { session: { access_token: "caller-token" } } });
    await cancelled;
    expect(fetch).not.toHaveBeenCalled();
    const active = new AbortController();
    await requestAdminJson("/api/admin/upload", init, () => active.signal.throwIfAborted());
    expect(fetch.mock.calls[0][1]).not.toHaveProperty("signal");
  });
});
