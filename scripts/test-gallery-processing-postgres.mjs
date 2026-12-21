import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

// Explicit opt-in local test, never a shared/remote database. No image pull,
// published port, bind mount, persistent volume, or dotenv/config-file reads.
const root = new URL("../", import.meta.url);
function command(args, options = {}) {
  const result = spawnSync("docker", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 2 * 1024 ** 2, ...options });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || "Local Docker command failed.");
  return result.stdout.trim();
}
const endpoint = command(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]);
if (!endpoint.startsWith("unix://")) throw new Error("Refusing a non-local Docker endpoint.");
const docker = (args, options) => command(["--host", endpoint, ...args], options);
const name = `bur1alrites-processing-test-${randomUUID()}`;
let started = false;
try {
  docker(["run", "--detach", "--rm", "--pull=never", "--network=none",
    "--name", name, "--memory=256m", "--cpus=0.5", "--shm-size=16m",
    "--tmpfs", "/var/lib/postgresql/data:rw,size=128m",
    "--tmpfs", "/var/run/postgresql:rw,size=8m",
    "--env", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:15-alpine"]);
  started = true;
  docker(["exec", name, "sh", "-c",
    "i=0; until [ \"$(cat /proc/1/comm)\" = postgres ] && pg_isready -U postgres >/dev/null 2>&1; do i=$((i+1)); [ \"$i\" -lt 300 ] || exit 1; sleep 0.1; done"]);
  const baseline = `
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges grant all on tables to anon, authenticated, service_role;
    alter default privileges grant execute on functions to anon, authenticated, service_role;
  `;
  const files = [
    "supabase/migrations/202608280001_gallery_items.sql",
    "supabase/migrations/202610010001_r2_upload_reservations.sql",
    "supabase/migrations/202612120005_gallery_processing_jobs.sql",
    "supabase/migrations/202612210001_gallery_graphile.sql",
    "supabase/tests/gallery-processing.sql",
    "supabase/tests/gallery-graphile.sql",
  ];
  const sql = baseline + files.map(path => readFileSync(new URL(path, root), "utf8")).join("\n");
  const output = docker(["exec", "--interactive", name, "psql", "-X", "-q", "--single-transaction", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], { input: sql });
  if (!output.includes("gallery Graphile SQL assertions passed")) throw new Error("Graphile assertions did not complete.");
  console.log("Legacy and Graphile gallery SQL assertions passed.");
  docker(["exec", "--interactive", name, "psql", "-X", "-q", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], {
    input: `
      select bur1alrites_private.set_gallery_graphile_enabled(false);
      insert into public.gallery_items (slug, width, height, title, client, type, year, upload_session_id)
      values ('race-a', 1, 1, 'test', 'test', 'test', '2026', '00000000-0000-0000-0000-000000000004'),
             ('race-b', 1, 1, 'test', 'test', 'test', '2026', '00000000-0000-0000-0000-000000000005');
      select public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000004');
      select public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000005');
    `,
  });
  const concurrentClaim = () => new Promise((resolve, reject) => {
    const child = spawn("docker", ["--host", endpoint, "exec", "--interactive", name, "psql",
      "-X", "-q", "-tA", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], { timeout: 15_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr || "Concurrent claim failed.")));
    child.stdin.end("begin; select count(*) from public.claim_gallery_processing(); select pg_sleep(0.2); commit;");
  });
  const claims = (await Promise.all([concurrentClaim(), concurrentClaim()])).sort();
  if (claims.join(",") !== "0,1") throw new Error("Concurrent claims did not serialize to exactly one live lease.");
  console.log("Concurrent claims passed: exactly one live lease.");
  console.log("Isolated PostgreSQL 15 test passed; disposing only its tmpfs container.");
} catch (error) {
  if (started) console.error(docker(["logs", name]));
  throw error;
} finally {
  if (started) docker(["stop", "--time", "1", name]);
}
