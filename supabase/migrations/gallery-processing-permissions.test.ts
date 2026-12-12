import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(new URL("./202612120005_gallery_processing_jobs.sql", import.meta.url), "utf8")
  .replace(/\s+/g, " ");
const signatures = [
  "public.enqueue_gallery_processing(uuid)",
  "public.claim_gallery_processing()",
  "public.renew_gallery_processing(bigint, uuid)",
  "public.finish_gallery_processing(bigint, uuid, boolean)",
  "public.gallery_processing_scan_exclusions()",
  "public.gallery_processing_queue_stats()",
];
describe("processing RPC-only access", () => {
  it.each(signatures)("limits %s to service_role", signature => {
    expect(migration).toContain(`revoke all on function ${signature} from public, anon, authenticated;`);
    expect(migration).toContain(`grant execute on function ${signature} to service_role;`);
  });
  it("keeps readiness and lease data out of the public catalogue and checks effective grants", () => {
    expect(migration).toContain("alter table bur1alrites_private.gallery_processing enable row level security;");
    expect(migration).toContain("revoke all on bur1alrites_private.gallery_processing from public, anon, authenticated, service_role;");
    expect(migration.match(/security definer set search_path = ''/g)).toHaveLength(6);
    expect(migration).toContain("has_function_privilege('anon', signature, 'EXECUTE')");
    expect(migration).toContain("has_function_privilege('authenticated', signature, 'EXECUTE')");
    expect(migration).toContain("has_function_privilege('service_role', signature, 'EXECUTE')");
    expect(migration).toContain("raise exception 'Gallery processing RPC privileges remain unsafe'");
    expect(migration).not.toContain("alter table public.gallery_items");
  });
});
