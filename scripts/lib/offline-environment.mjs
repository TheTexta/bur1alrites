import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const nextBinary = require.resolve("next/dist/bin/next");

export function offlineEnvironment() {
  // Next loads env files even if the parent process was sanitized. Refuse rather
  // than rename, overwrite or risk reading a developer's production credentials.
  const files = [".env", ".env.local", ".env.production", ".env.production.local", ".env.development", ".env.development.local"];
  if (files.some(file => existsSync(resolve(file)))) {
    throw new Error("Offline checks require a clean checkout without Next .env files (the example is safe).");
  }
  const env = {};
  for (const name of ["PATH", "HOME", "USER", "TMPDIR", "TMP", "TEMP", "SystemRoot", "CI", "FORCE_COLOR", "PLAYWRIGHT_BROWSERS_PATH"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return {
    ...env,
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:43199",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "offline-public-key",
    SUPABASE_SERVICE_ROLE_KEY: "",
    NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:4313",
    NEXT_PUBLIC_PORTFOLIO_IMAGE_BASE_PATH: "portfolio-images",
    NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL: "https://cms-media.invalid/bur1alrites",
    NEXT_PUBLIC_CLOUDFLARE_R2_MEDIA_URL: "https://cms-media.invalid/bur1alrites",
    CMS_ACCESS_MODE: "legacy",
    HLS_JOBS_ENABLED: "false",
  };
}
