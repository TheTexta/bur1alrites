// Offline, fixture-only browser acceptance. Requires a local Next server using
// the dummy configuration documented in docs/admin-gallery.md, plus FFmpeg.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.CMS_TEST_BASE_URL || "http://127.0.0.1:4313";
assert(["127.0.0.1", "localhost"].includes(new URL(base).hostname), "Browser tests only accept a loopback server.");
const artifacts = process.env.CMS_BROWSER_ARTIFACTS || await mkdtemp(join(tmpdir(), "bur1alrites-cms-"));
await mkdir(artifacts, { recursive: true });
const source = join(artifacts, "fixture.mp4");
execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", source]);
execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", source, "-c", "copy", "-hls_time", "1", "-hls_playlist_type", "vod", join(artifacts, "playback.m3u8")]);
execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", source, "-frames:v", "1", join(artifacts, "poster.jpg")]);

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", error => errors.push(error.message));
let items = [
  { slug: "alpha", title: "Alpha", status: "published" },
  { slug: "beta", title: "Beta", status: "archived" },
  { slug: "gamma", title: "Gamma", status: "published" },
  { slug: "processing", title: "Processing clip", status: "processing" },
  { slug: "failed", title: "Failed clip", status: "failed", processing_error: "Fixture encode failure" },
].map((item, index) => ({ extension: "mp4", width: 320, height: 180, client: "Fixture client", type: "clip", year: "2026", sort_order: index, processing_error: null, ...item }));
let galleryFailure = true;
let saveFailure = true;
let reorderFailure = false;
let confirmationFailure = true;
let prepared = 0;
let confirmations = 0;
let transferred = 0;
let expired = false;
const confirmationsTokens = [];
const unexpected = [];
const session = {
  access_token: `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, sub: "fixture-user" })).toString("base64url")}.fixture`,
  refresh_token: "fixture-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600,
  expires_in: 3600, token_type: "bearer", user: { id: "fixture-user", app_metadata: { bur1alrites_admin: true } },
};
await context.addInitScript(value => {
  if (!localStorage.getItem("fixture-signed-out")) localStorage.setItem("sb-127-auth-token", JSON.stringify(value));
  if (!localStorage.getItem("dextery.cms.theme.v1")) localStorage.setItem("dextery.cms.theme.v1", "light");
}, session);
const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
await context.route("**/*", async route => {
  const request = route.request();
  const url = new URL(request.url());
  if (url.pathname.startsWith("/api/admin/")) {
    assert.equal(url.origin, base);
    assert.equal(request.headers().authorization, `Bearer ${session.access_token}`);
    if (expired) return json(route, { error: "Fixture session expired." }, 401);
    if (url.pathname === "/api/admin/me") return json(route, { ok: true });
    if (url.pathname === "/api/admin/gallery" && request.method() === "GET") {
      if (galleryFailure) return json(route, { error: "Fixture gallery outage." }, 503);
      return json(route, { items });
    }
    if (url.pathname === "/api/admin/gallery/reorder") {
      if (reorderFailure) { reorderFailure = false; return json(route, { error: "Fixture order response lost." }, 503); }
      const { slug, direction } = request.postDataJSON();
      const position = items.findIndex(item => item.slug === slug);
      const next = [...items];
      const [item] = next.splice(position, 1);
      next.splice(position + (direction === "up" ? -1 : 1), 0, item);
      items = next;
      return json(route, { items });
    }
    if (url.pathname.startsWith("/api/admin/gallery/") && request.method() === "PATCH") {
      if (saveFailure) { saveFailure = false; return json(route, { error: "Fixture save outage." }, 503); }
      const slug = decodeURIComponent(url.pathname.split("/").pop());
      const values = request.postDataJSON();
      items = items.map(item => item.slug === slug ? { ...item, ...values } : item);
      return json(route, { item: items.find(item => item.slug === slug) });
    }
    if (url.pathname === "/api/admin/upload") {
      const body = request.postDataJSON();
      if (request.method() === "POST") { prepared++; return json(route, { session: "same-page-fixture-session", partCount: 1, partSize: 32 * 1024 ** 2 }); }
      if (request.method() === "PATCH") return json(route, { parts: [{ partNumber: 1, url: `${base}/offline-part` }] });
      if (request.method() === "PUT") {
        confirmations++;
        confirmationsTokens.push(body.session);
        if (confirmationFailure) return json(route, { error: "Fixture confirmation response lost." }, 503);
        return json(route, { item: { slug: "fixture", status: "processing" } });
      }
      if (request.method() === "DELETE") return json(route, { aborted: true });
    }
    throw new Error(`Unexpected admin fixture request: ${request.method()} ${url.pathname}`);
  }
  if (url.origin === base && url.pathname === "/offline-part") {
    transferred++;
    return route.fulfill({ status: 200, headers: { ETag: '"fixture-part"' } });
  }
  if (url.hostname === "cms-media.invalid") {
    if (url.pathname.endsWith(".jpg")) return route.fulfill({ contentType: "image/jpeg", body: await readFile(join(artifacts, "poster.jpg")) });
    if (url.pathname.endsWith(".m3u8")) return route.fulfill({ contentType: "application/vnd.apple.mpegurl", body: await readFile(join(artifacts, "playback.m3u8")), headers: { "access-control-allow-origin": "*" } });
    if (/\/playback\d+\.ts$/.test(url.pathname)) return route.fulfill({ contentType: "video/mp2t", body: await readFile(join(artifacts, url.pathname.split("/").pop())), headers: { "access-control-allow-origin": "*" } });
    throw new Error(`Unexpected fixture media path: ${url.pathname}`);
  }
  if (url.origin === base) return route.continue();
  if (url.hostname === "va.vercel-scripts.com") return route.fulfill({ contentType: "application/javascript", body: "" });
  // Never contact Supabase, R2, analytics or another real service.
  unexpected.push(url.origin);
  return route.abort();
});

const clip = slug => page.locator(`[data-gallery-slug="${slug}"]`);
const check = async (condition, message) => {
  await page.waitForFunction(condition, null, { timeout: 15000 });
  if (message) console.log(`PASS ${message}`);
};
try {
  await page.goto(`${base}/admin/dashboard`);
  await page.getByRole("button", { name: "Retry gallery", exact: true }).waitFor();
  galleryFailure = false;
  await page.getByRole("button", { name: "Retry gallery", exact: true }).click();
  await clip("alpha").getByRole("heading", { name: "1. Alpha", exact: true }).waitFor();
  assert.equal(await page.getByLabel("Appearance", { exact: true }).isVisible(), false, "Appearance starts inside the closed Account tray");
  assert.equal(await page.getByRole("button", { name: "Sign out", exact: true }).isVisible(), false);
  await page.getByRole("button", { name: "Account", exact: true }).focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.getByRole("button", { name: "Close", exact: true }).getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator(".cms-account").count(), 1, "Only the shared tray owns cms-account");
  assert.equal(await page.getByRole("button", { name: "Sign out", exact: true }).isVisible(), true);
  assert.equal(await page.getByRole("link", { name: "View site", exact: true }).isVisible(), true);
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("button", { name: "Account", exact: true }).evaluate(node => document.activeElement === node), true, "Escape closes Account and restores toggle focus");
  assert.equal(await clip("beta").getByRole("link", { name: /archived clip’s public direct link/ }).getAttribute("href"), "/?video=beta");
  assert.equal(await clip("processing").getByRole("button", { name: /Play preview/ }).count(), 0);
  await page.screenshot({ path: join(artifacts, "gallery-desktop-light.png"), fullPage: true });

  await clip("alpha").getByRole("button", { name: /Drag alpha/ }).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await clip("alpha").getByRole("heading", { name: "2. Alpha", exact: true }).waitFor();
  await check(() => document.activeElement?.classList.contains("clip-grip"), "keyboard reorder restores focus");
  const drag = await page.evaluateHandle(() => new DataTransfer());
  await clip("gamma").locator(".clip-grip").dispatchEvent("dragstart", { dataTransfer: drag });
  await clip("beta").dispatchEvent("dragover", { dataTransfer: drag });
  await clip("beta").dispatchEvent("drop", { dataTransfer: drag });
  await clip("gamma").getByRole("heading", { name: "1. Gamma", exact: true }).waitFor();
  console.log("PASS drag and keyboard ordering use saved server order");

  await page.getByRole("button", { name: /^published ·/ }).click();
  await clip("alpha").getByLabel("Title", { exact: true }).fill("Alpha revised");
  assert.equal(await clip("alpha").getByRole("button", { name: /Move alpha up/ }).isDisabled(), true);
  await clip("alpha").getByLabel(/^Visibility/).selectOption("archived");
  assert.equal(await clip("alpha").locator(".clip-state").textContent(), "published");
  await clip("alpha").getByRole("button", { name: "Save changes", exact: true }).click();
  await clip("alpha").getByRole("alert").filter({ hasText: "Your edits are still here" }).waitFor();
  assert.equal(await clip("alpha").getByLabel("Title", { exact: true }).inputValue(), "Alpha revised");
  await clip("alpha").getByRole("button", { name: "Save changes", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-gallery-slug="alpha"]'));
  await page.getByRole("button", { name: /^archived ·/ }).click();
  await clip("alpha").getByRole("link", { name: /archived clip’s public direct link/ }).waitFor();
  await page.getByRole("button", { name: /^All clips ·/ }).click();
  console.log("PASS save errors retain edits; archived direct links remain explicit");

  reorderFailure = true;
  await clip("gamma").getByRole("button", { name: "Move gamma down", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Some moves may have saved" }).waitFor();
  await page.getByRole("button", { name: "Retry gallery", exact: true }).click();
  await page.getByRole("button", { name: /^archived ·/ }).click();
  assert.equal(await page.locator("[data-gallery-slug]").count(), 2);
  assert.equal(await clip("alpha").locator(".clip-grip").isDisabled(), true);
  await page.getByRole("button", { name: /^All clips ·/ }).click();

  await clip("gamma").getByRole("button", { name: "Play preview for Gamma", exact: true }).click();
  await check(() => document.querySelector('[data-gallery-slug="gamma"] video')?.currentTime > 0, "generated HLS preview plays fixture media");
  await clip("gamma").getByRole("button", { name: "Stop preview", exact: true }).click();
  assert.equal(await clip("gamma").getByRole("link", { name: "Inspect generated poster" }).count(), 1);
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByLabel("Appearance", { exact: true }).selectOption("dark");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  assert.equal(await page.locator(".cms").getAttribute("data-cms-theme"), "dark");
  await page.screenshot({ path: join(artifacts, "gallery-desktop-dark.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(artifacts, "gallery-mobile-dark.png"), fullPage: true });
  await check(() => document.documentElement.scrollWidth <= innerWidth, "mobile gallery has no horizontal overflow");
  await page.setViewportSize({ width: 320, height: 844 });
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await check(() => document.documentElement.scrollWidth <= innerWidth, "320px Account tray has no horizontal overflow");
  await page.screenshot({ path: join(artifacts, "account-320-dark.png"), fullPage: true });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });

  await page.getByRole("button", { name: "Add clip", exact: true }).click();
  await page.locator("#clip-file").setInputFiles({ name: "not-a-video.txt", mimeType: "text/plain", buffer: Buffer.from("fixture") });
  await page.getByRole("alert").filter({ hasText: "Choose a MOV or MP4" }).waitFor();
  await page.locator("#clip-file").setInputFiles(source);
  await page.getByRole("button", { name: "Upload source", exact: true }).waitFor();
  await check(() => !document.querySelector('.clip-transfer button[type="submit"]')?.disabled, "local metadata and source preview prepare upload");
  await page.locator("#clip-client").fill("Fixture client");
  await check(() => [...document.querySelectorAll(".clip-upload *")].filter(element => element.getClientRects().length).every(element => element.getBoundingClientRect().right <= innerWidth), "mobile upload controls stay inside the viewport");
  await page.screenshot({ path: join(artifacts, "upload-mobile-dark.png"), fullPage: true });
  await page.getByRole("button", { name: "Upload source", exact: true }).click();
  await page.getByRole("button", { name: "Retry confirmation", exact: true }).waitFor({ timeout: 20000 });
  assert.equal(prepared, 1);
  assert.equal(transferred, 1);
  assert.equal(confirmations, 3);
  await page.getByRole("button", { name: "Gallery", exact: true }).click();
  await page.getByRole("button", { name: /Add clip · In progress/ }).click();
  await page.getByRole("button", { name: "Retry confirmation", exact: true }).waitFor();
  assert.equal(await page.locator("#clip-title").isDisabled(), true);
  confirmationFailure = false;
  await page.getByRole("button", { name: "Retry confirmation", exact: true }).click();
  await page.getByRole("button", { name: "Open gallery", exact: true }).waitFor();
  assert.equal(prepared, 1);
  assert.equal(transferred, 1);
  assert.equal(confirmations, 4);
  assert.deepEqual(confirmationsTokens, Array(4).fill("same-page-fixture-session"));
  console.log("PASS same-page confirmation retry survives tab navigation, without another source upload");

  await page.reload();
  await page.waitForFunction(() => document.querySelector(".cms")?.dataset.cmsTheme === "dark");
  await clip("gamma").getByRole("heading", { name: "1. Gamma", exact: true }).waitFor();
  expired = true;
  await page.getByRole("button", { name: "Refresh gallery", exact: true }).click();
  await page.getByRole("heading", { name: "Sign in", exact: true }).waitFor();
  await page.getByRole("alert").filter({ hasText: "Your session ended" }).waitFor();
  await page.screenshot({ path: join(artifacts, "login-mobile.png"), fullPage: true });
  assert.equal(errors.length, 0, errors.join("\n"));
  assert.deepEqual(unexpected, [], `Blocked unexpected external requests: ${unexpected.join(", ")}`);
  console.log(`PASS admin sign-in, themes, mobile layout and browser errors\nArtifacts: ${artifacts}`);
} finally {
  await browser.close();
}
