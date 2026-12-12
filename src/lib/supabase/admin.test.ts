import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ create: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient: mock.create }));
import { requirePortfolioAdmin } from "./admin";

const request = (token = "verified-user-jwt") => new Request("https://site.example/api/admin/me", {
  headers: token ? { authorization: `Bearer ${token}` } : {},
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "public-test-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "must-not-be-used-for-membership");
  vi.stubEnv("CMS_ACCESS_MODE", "");
  mock.create.mockReturnValue({ auth: { getUser: mock.getUser }, rpc: mock.rpc });
  mock.getUser.mockResolvedValue({ data: { user: { app_metadata: { bur1alrites_admin: true } } }, error: null });
  mock.rpc.mockResolvedValue({ data: true, error: null });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("site-scoped CMS authorization", () => {
  it("defaults to the legacy claim, with no membership lookup", async () => {
    expect(await requirePortfolioAdmin(request())).toBeNull();
    expect(mock.rpc).not.toHaveBeenCalled();
    mock.getUser.mockResolvedValue({ data: { user: { app_metadata: { other_site_admin: true } } }, error: null });
    expect((await requirePortfolioAdmin(request()))?.status).toBe(403);
  });
  it("rejects missing or invalid sessions before membership lookup", async () => {
    vi.stubEnv("CMS_ACCESS_MODE", "shared");
    expect((await requirePortfolioAdmin(request("")))?.status).toBe(401);
    expect(mock.create).not.toHaveBeenCalled();
    mock.getUser.mockResolvedValue({ data: { user: null }, error: new Error("Invalid") });
    expect((await requirePortfolioAdmin(request()))?.status).toBe(401);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("uses the verified caller JWT and anon key, never the service role, in shared mode", async () => {
    vi.stubEnv("CMS_ACCESS_MODE", "shared");
    mock.getUser.mockResolvedValue({ data: { user: { app_metadata: {} } }, error: null });
    expect(await requirePortfolioAdmin(request())).toBeNull();
    expect(mock.getUser).toHaveBeenCalledWith("verified-user-jwt");
    expect(mock.create).toHaveBeenCalledExactlyOnceWith("https://supabase.invalid", "public-test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: "Bearer verified-user-jwt" } },
    });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("cms_has_access", { p_project: "bur1alrites" });
    expect(mock.getUser.mock.invocationCallOrder[0]).toBeLessThan(mock.rpc.mock.invocationCallOrder[0]);
  });
  it.each([
    { data: false, error: null }, { data: null, error: null },
    { data: true, error: { message: "unavailable" } }, { data: "true", error: null },
  ])("fails closed for a denied or malformed shared membership result", async result => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("CMS_ACCESS_MODE", "shared");
    mock.rpc.mockResolvedValue(result);
    expect((await requirePortfolioAdmin(request()))?.status).toBe(403);
  });
  it("fails closed if the shared lookup throws or the mode is unknown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("CMS_ACCESS_MODE", "shared");
    mock.rpc.mockRejectedValue(new Error("private-service-detail"));
    expect((await requirePortfolioAdmin(request()))?.status).toBe(403);
    expect(warn).toHaveBeenCalledWith("CMS membership", "bur1alrites", "unavailable");
    vi.stubEnv("CMS_ACCESS_MODE", "typo");
    mock.rpc.mockClear();
    expect((await requirePortfolioAdmin(request()))?.status).toBe(403);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it.each([true, false])("shadow keeps the legacy decision %s despite disagreement", async legacy => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("CMS_ACCESS_MODE", "shadow");
    mock.getUser.mockResolvedValue({ data: { user: { app_metadata: { bur1alrites_admin: legacy } } }, error: null });
    mock.rpc.mockResolvedValue({ data: !legacy, error: null });
    const result = await requirePortfolioAdmin(request());
    expect(result?.status ?? 200).toBe(legacy ? 200 : 403);
  });
  it("shadow retains legacy access on a lookup outage", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("CMS_ACCESS_MODE", "shadow");
    mock.rpc.mockRejectedValue(new Error("offline"));
    expect(await requirePortfolioAdmin(request())).toBeNull();
  });
  it("reports missing auth configuration without invoking privileged clients", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    expect((await requirePortfolioAdmin(request()))?.status).toBe(503);
    expect(mock.create).not.toHaveBeenCalled();
  });
});
