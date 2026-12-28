import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authorize = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ requirePortfolioAdmin: authorize }));

import { GET } from "./route";

const base = "https://site.example/api/admin/dextery-media";
const id = "10000000-0000-0000-0000-000000000001";
const request = (path: string) => new Request(`${base}${path}`, {
  headers: { Authorization: "Bearer caller-token", "X-Project": "another-project" },
});
const upstream = vi.fn();

beforeEach(() => {
  authorize.mockReset().mockResolvedValue(null);
  upstream.mockReset().mockImplementation(async () => Response.json({ items: [], total: 0 }));
  vi.stubGlobal("fetch", upstream);
  vi.stubEnv("DEXTERY_MEDIA_ENABLED", "true");
  vi.stubEnv("DEXTERY_MEDIA_ORIGIN", "https://media.example");
  vi.stubEnv("DEXTERY_MEDIA_TOKEN", "fixture-project-token");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("admin shared catalogue browser", () => {
  it.each([401, 403])("keeps an upstream %s separate from the editor's session", async status => {
    upstream.mockResolvedValue(Response.json({ error: "Project token rejected" }, { status }));
    const response = await GET(request("/assets"));
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "Shared videos are unavailable. Ask a site administrator to check access." });
  });

  it.each([401, 403])("fails closed with %s before contacting the upstream", async status => {
    authorize.mockResolvedValue(Response.json({ error: "Denied" }, { status }));
    const response = await GET(request("/assets"));
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("uses only the configured origin and project token for list requests", async () => {
    const response = await GET(request("/assets?kind=video&limit=24&offset=0&q=clip"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ items: [], total: 0 });
    const [[url, init]] = upstream.mock.calls;
    expect(url).toBe("https://media.example/assets?kind=video&limit=24&offset=0&q=clip");
    expect(init.headers.get("authorization")).toBe("Bearer fixture-project-token");
    expect(init.headers.has("x-project")).toBe(false);
    expect(init.redirect).toBe("error");
  });

  it("returns a signed preview in a non-cacheable response", async () => {
    const preview = { id, playbackUrl: "https://preview.example/playlist.m3u8?signature=fixture", expiresAt: "2027-01-01" };
    upstream.mockResolvedValue(Response.json(preview));
    const response = await GET(request(`/assets/${id}/preview`));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(preview);
  });

  it("blocks unexpected queries, paths and a disabled catalogue without reaching upstream", async () => {
    expect((await GET(request("/assets?project=other"))).status).toBe(400);
    expect((await GET(request(`/assets/${id}/publish`))).status).toBe(404);
    expect((await GET(request("/assets/not-an-id/preview"))).status).toBe(404);
    vi.stubEnv("DEXTERY_MEDIA_ENABLED", "false");
    expect((await GET(request("/assets"))).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });
});
