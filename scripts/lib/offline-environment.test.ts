import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { basename } from "node:path";
vi.mock("node:fs", () => ({ existsSync: vi.fn() }));
import { offlineEnvironment } from "./offline-environment.mjs";

beforeEach(() => vi.mocked(existsSync).mockReturnValue(false));
afterEach(() => vi.unstubAllEnvs());

describe("offline command environment", () => {
  it("drops inherited credentials and overrides service locations with dummy values", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fictional-production-key");
    vi.stubEnv("CLOUDFLARE_SECRET_KEY", "fictional-production-secret");
    vi.stubEnv("UNRELATED_SECRET", "fictional-secret");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://production.invalid");
    const env = offlineEnvironment();
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe("");
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(env.NEXT_PUBLIC_CLOUDFLARE_R2_MEDIA_URL).toContain("cms-media.invalid");
    expect(env).not.toHaveProperty("CLOUDFLARE_SECRET_KEY");
    expect(env).not.toHaveProperty("UNRELATED_SECRET");
    expect(env.HLS_JOBS_ENABLED).toBe("false");
  });
  it.each([".env", ".env.local", ".env.production", ".env.production.local", ".env.development", ".env.development.local"])(
    "refuses %s without reading or modifying its contents", file => {
      vi.mocked(existsSync).mockImplementation(path => basename(String(path)) === file);
      expect(() => offlineEnvironment()).toThrow("clean checkout");
    },
  );
});
