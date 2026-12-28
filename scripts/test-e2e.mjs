import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { createBrowserArtifacts, onBrowserInterrupt, withMediaFixtures } from "./lib/cms-browser-fixtures.mjs";
import { offlineEnvironment, nextBinary } from "./lib/offline-environment.mjs";

const env = offlineEnvironment();
const artifacts = await createBrowserArtifacts("e2e");
const items = ["alpha", "gamma", "beta"].map((slug, index) => ({
  slug, extension: "mp4", width: 320, height: 180,
  title: ["Alpha", "Gamma", "Beta"][index], client: "Fixture client", type: "clip", year: "2026",
  status: slug === "beta" ? "archived" : "published", sort_order: index,
}));
const fixture = createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (request.method !== "GET" || url.pathname !== "/rest/v1/gallery_items") {
    response.writeHead(405).end();
    return;
  }
  const columns = (url.searchParams.get("select") || "").split(",");
  const status = url.searchParams.get("status");
  const rows = items.filter(item => !status || status === `eq.${item.status}`);
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(rows.map(item => Object.fromEntries(columns.map(column => [column, item[column]])))));
});
let server;
let stopped = false;
let browserTest;
let stopListening;

function closeHttpServer(httpServer) {
  return new Promise(resolve => httpServer.close(resolve));
}

async function run(script) {
  if (process.exitCode) return;
  browserTest = spawn(process.execPath, [script], {
    stdio: "inherit",
    env: { ...env, DEX_EVIDENCE_DIR: process.env.DEX_EVIDENCE_DIR },
  });
  const [code] = await once(browserTest, "exit");
  browserTest = undefined;
  if (!process.exitCode) assert.equal(code, 0, `${script} failed`);
}
try {
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const fixturePort = fixture.address().port;
  const reservation = createServer();
  let port;
  try {
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    port = reservation.address().port;
  } finally {
    await closeHttpServer(reservation);
  }
  Object.assign(env, {
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${fixturePort}`,
    SUPABASE_SERVICE_ROLE_KEY: "offline-service-key",
    NEXT_PUBLIC_SITE_URL: `http://127.0.0.1:${port}`,
    CMS_TEST_BASE_URL: `http://127.0.0.1:${port}`,
    CMS_BROWSER_RUN_ARTIFACTS: artifacts,
    DEXTERY_MEDIA_ENABLED: "true",
  });
  server = spawn(process.execPath, [nextBinary, "dev", "--webpack", "--hostname", "127.0.0.1", "--port", String(port)], {
    stdio: "inherit", env,
  });
  server.on("exit", () => { stopped = true; });
  server.on("error", error => { console.error(error.message); stopped = true; });
  stopListening = onBrowserInterrupt(signal => browserTest?.kill(signal));

  let ready = false;
  for (let attempt = 0; attempt < 120 && !stopped && !process.exitCode; attempt++) {
    try {
      const response = await fetch(`${env.CMS_TEST_BASE_URL}/admin`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) { ready = true; break; }
    } catch { /* The local compiler may still be starting. */ }
    await delay(500);
  }
  if (!process.exitCode) {
    assert(ready, "Offline Next server did not become ready.");
    await withMediaFixtures(async directory => {
      env.CMS_BROWSER_MEDIA_FIXTURES = directory;
      await run("scripts/test-cms-browser.mjs");
      await run("scripts/test-cms-adoption-browser.mjs");
      await run("scripts/test-public-browser.mjs");
    });
  }
} finally {
  try {
    if (server && !stopped) {
      server.kill("SIGTERM");
      await Promise.race([once(server, "exit"), delay(5_000).then(() => {
        if (!stopped) server.kill("SIGKILL");
      })]);
    }
  } finally {
    await closeHttpServer(fixture);
    stopListening?.();
    console.log(`Fixture artifacts: ${artifacts}`);
  }
}
