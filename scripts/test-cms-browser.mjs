// Offline, fixture-only browser acceptance. Requires a local Next server using
// the dummy configuration documented in docs/admin-gallery.md, plus FFmpeg.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { createBrowserArtifacts, withMediaFixtures } from "./lib/cms-browser-fixtures.mjs";

const base = process.env.CMS_TEST_BASE_URL || "http://127.0.0.1:4313";
assert(["127.0.0.1", "localhost"].includes(new URL(base).hostname), "Browser tests only accept a loopback server.");
const artifacts = process.env.CMS_BROWSER_RUN_ARTIFACTS || await createBrowserArtifacts("cms");
console.log(`Artifacts: ${artifacts}`);

async function readMediaFixtures(directory) {
  const filenames = await readdir(directory);
  return new Map(await Promise.all(filenames.map(async name => [name, await readFile(join(directory, name))])));
}

const mediaDirectory = process.env.CMS_BROWSER_MEDIA_FIXTURES;
const mediaFixtures = mediaDirectory
  ? await readMediaFixtures(mediaDirectory)
  : await withMediaFixtures(readMediaFixtures);
if (process.exitCode) process.exit();
const fixtureFile = name => {
  const file = mediaFixtures.get(name);
  assert(file, `Missing media fixture: ${name}`);
  return file;
};

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const sharedAssetId = "10000000-0000-0000-0000-000000000001";
let sharedPreviewRequests = 0;
let version = 0;
const nextVersion = () => new Date(++version * 1000).toISOString();
let lastItemId = 100;
const galleryItem = (item, sort_order) => ({
  id: ++lastItemId, extension: "mp4", width: 320, height: 180, client: "Fixture client",
  type: "clip", year: "2026", sort_order, processing_error: null, updated_at: nextVersion(), ...item,
});
let items = [
  { slug: "alpha", title: "Alpha", status: "published" },
  { slug: "beta", title: "Beta", status: "archived" },
  { slug: "gamma", title: "Gamma", status: "published" },
  { slug: "processing", title: "Processing clip", status: "processing" },
  { slug: "failed", title: "Failed clip", status: "failed", processing_error: "Fixture encode failure" },
].map(galleryItem);
let galleryFailure = true;
let saveFailure = true;
const saveAttempts = [];
let loseSaveResponse = false;
let delaySave = false;
let finishDelayedSave;
let inventoryReads = 0;
let reorderFailure = false;
let confirmationResult = null;
let uploadToCommit;
let preparationHold;
let transferHold;
let confirmationHold;
let signingExpired = false;
let cleanupAcknowledged = true;
let uploadDeletes = 0;
let signOutCalls = 0;
let prepared = 0;
let confirmations = 0;
let transferred = 0;
let expired = false;
let mediaFailure = true;
let mediaDeleteFailure = false;
let missingReceipt = false;
let mediaDeletes = 0;
const mediaFile = (key, size = 123) => ({ key, size, modified: "2026-12-09T00:00:00.000Z", etag: '"fixture"', contentType: "video/quicktime" });
let unusedMedia = [{
  id: "object:expired.mov", title: "incoming/expired.mov", slug: "expired",
  status: "eligible", galleryStatus: null, dimensions: null,
  reason: "Verified unused expired incoming original (older than 48 hours). No registered clip, final master, poster or stream exists.",
  files: [mediaFile("portfolio-images/incoming/expired.mov")], deleteToken: "fixture-review",
  originalUrl: null, posterUrl: null, streamUrl: null,
}, {
  id: "object:uncertain.mov", title: "incoming/uncertain.mov", slug: "uncertain",
  status: "eligible", galleryStatus: null, dimensions: null,
  reason: "Verified unused expired incoming original (older than 48 hours). No registered clip, final master, poster or stream exists.",
  files: [mediaFile("portfolio-images/incoming/uncertain.mov")], deleteToken: "fixture-review-uncertain",
  originalUrl: null, posterUrl: null, streamUrl: null,
}];
const mediaEntries = () => [
  ...items.map(item => ({
    id: `clip:${item.slug}`, slug: item.slug, title: item.title,
    status: "registered", galleryStatus: item.status, dimensions: "320 × 180",
    reason: item.status === "archived" ? "The room is hidden. Media file URLs stay public." : "In use by this clip.",
    files: [mediaFile(`portfolio-images/${item.slug}.mp4`), mediaFile(`portfolio-images/posters/${item.slug}.jpg`)],
    originalUrl: `https://cms-media.invalid/bur1alrites/portfolio-images/${item.slug}.mp4`,
    posterUrl: `https://cms-media.invalid/bur1alrites/portfolio-images/posters/${item.slug}.jpg`,
    streamUrl: null,
  })),
  ...unusedMedia,
  {
    id: "clip:orphan", slug: "orphan", title: "orphan", status: "blocked", galleryStatus: null, dimensions: null,
    reason: "Not verified unused. Finalized sources may be scanned by the worker; ownership or references are uncertain.",
    files: [mediaFile("portfolio-images/orphan.mov")], originalUrl: null, posterUrl: null, streamUrl: null,
  },
];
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
    if (url.pathname === "/api/admin/dextery-media/assets") {
      assert.equal(url.searchParams.get("kind"), "video");
      const items = url.searchParams.get("q") === "no match" ? [] : [{
        id: sharedAssetId, project: "bur1alrites", kind: "video", filename: "shared-fixture.mp4",
        contentType: "video/mp4", size: 1024, status: "ready", partSize: 8 * 1024 ** 2,
      }];
      return json(route, { items, total: items.length });
    }
    if (url.pathname === `/api/admin/dextery-media/assets/${sharedAssetId}/preview`) {
      sharedPreviewRequests++;
      return json(route, {
        id: sharedAssetId, status: "ready", playbackUrl: "https://cms-media.invalid/shared/playback.m3u8?signature=fixture",
        posterUrl: "https://cms-media.invalid/shared/poster.jpg?signature=fixture", expiresAt: "2027-01-01",
      });
    }
    if (url.pathname === "/api/admin/media") {
      if (request.method() === "GET") inventoryReads++;
      if (request.method() === "GET") return mediaFailure ? json(route, { error: "Fixture media inventory unavailable." }, 503) : json(route, { entries: mediaEntries(), deletionEnabled: true });
      if (request.method() === "DELETE") {
        mediaDeletes++;
        if (missingReceipt) return json(route, {});
        if (mediaDeleteFailure) return json(route, { error: "Removal was refused or its outcome could not be verified. Refresh Media before trying again." }, 409);
        const body = request.postDataJSON();
        assert.equal(body.confirmation, "DELETE expired.mov");
        assert.equal(body.token, "fixture-review");
        unusedMedia = unusedMedia.filter(entry => entry.id !== body.id);
        return json(route, { removed: true });
      }
    }
    if (url.pathname === "/api/admin/gallery" && request.method() === "GET") {
      if (galleryFailure) return json(route, { error: "Fixture gallery outage." }, 503);
      const id = url.searchParams.get("id");
      if (id !== null) return json(route, { item: items.find(item => String(item.id) === id) ?? null });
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
      const slug = decodeURIComponent(url.pathname.split("/").pop());
      const { expectedId, expectedUpdatedAt, ...values } = request.postDataJSON();
      saveAttempts.push({ slug, expectedId, expectedUpdatedAt, values });
      const findTarget = () => items.find(item => item.slug === slug && item.id === expectedId && item.updated_at === expectedUpdatedAt);
      if (!findTarget()) return json(route, { error: "Clip changed." }, 412);
      if (saveFailure) { saveFailure = false; return json(route, { error: "Fixture save outage." }, 503); }
      const commit = () => {
        const target = findTarget();
        if (!target) return null;
        Object.assign(target, values, { updated_at: nextVersion() });
        return target;
      };
      if (delaySave) {
        delaySave = false;
        finishDelayedSave = commit;
        return route.abort("failed");
      }
      const item = commit();
      if (loseSaveResponse) {
        loseSaveResponse = false;
        return route.abort("failed");
      }
      return json(route, { item });
    }
    if (url.pathname === "/api/admin/upload") {
      const body = request.postDataJSON();
      if (request.method() === "POST") {
        prepared++;
        if (uploadToCommit) {
          assert.equal(body.slug, uploadToCommit.slug);
          assert.equal(body.title, uploadToCommit.title);
        }
        await preparationHold?.promise;
        return json(route, { session: "same-page-fixture-session", partCount: 1, partSize: 32 * 1024 ** 2 });
      }
      if (request.method() === "PATCH") return signingExpired
        ? json(route, { error: "Fixture session expired." }, 401)
        : json(route, { parts: [{ partNumber: 1, url: `${base}/offline-part` }] });
      if (request.method() === "PUT") {
        confirmations++;
        confirmationsTokens.push(body.session);
        await confirmationHold?.promise;
        if (uploadToCommit) {
          items.push(uploadToCommit);
          uploadToCommit = undefined;
        }
        if (!confirmationResult) return route.abort("failed");
        return json(route, confirmationResult.body, confirmationResult.status);
      }
      if (request.method() === "DELETE") {
        uploadDeletes++;
        return json(route, { aborted: cleanupAcknowledged });
      }
    }
    throw new Error(`Unexpected admin fixture request: ${request.method()} ${url.pathname}`);
  }
  if (url.origin === base && url.pathname === "/offline-part") {
    transferred++;
    await transferHold?.promise;
    return route.fulfill({ status: 200, headers: { ETag: '"fixture-part"' } });
  }
  if (url.origin === new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || base).origin && url.pathname === "/auth/v1/logout") {
    signOutCalls++;
    return json(route, { message: "Fixture sign-out unavailable." }, 503);
  }
  if (url.hostname === "cms-media.invalid") {
    if (url.pathname.endsWith(".jpg")) return route.fulfill({ contentType: "image/jpeg", body: fixtureFile("poster.jpg") });
    if (url.pathname.endsWith(".m3u8")) return route.fulfill({ contentType: "application/vnd.apple.mpegurl", body: fixtureFile("playback.m3u8"), headers: { "access-control-allow-origin": "*" } });
    if (/\/playback\d+\.ts$/.test(url.pathname)) return route.fulfill({ contentType: "video/mp2t", body: fixtureFile(url.pathname.split("/").pop()), headers: { "access-control-allow-origin": "*" } });
    throw new Error(`Unexpected fixture media path: ${url.pathname}`);
  }
  if (url.origin === base) return route.continue();
  if (url.hostname === "va.vercel-scripts.com") return route.fulfill({ contentType: "application/javascript", body: "" });
  // Never contact Supabase, R2, analytics or another real service.
  unexpected.push(url.origin);
  return route.abort();
});

const clip = slug => page.locator(`[data-gallery-slug="${slug}"]`);
const submitClip = async slug => {
  const response = page.waitForResponse(result =>
    result.url() === `${base}/api/admin/gallery/${slug}` && result.request().method() === "PATCH");
  await clip(slug).getByRole("button", { name: "Save changes", exact: true }).click();
  return (await response).status();
};
const check = async (condition, message) => {
  await page.waitForFunction(condition, null, { timeout: 15000 });
  if (message) console.log(`PASS ${message}`);
};
const clickHeader = async name => {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await check(() => {
    const rect = document.querySelector(".cms-masthead")?.getBoundingClientRect();
    return window.scrollY === 0 && rect && rect.top >= 0 && rect.bottom <= innerHeight;
  });
  const control = page.locator(".cms-masthead").getByRole("button", { name, exact: true });
  assert.equal(await control.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.left >= 0
      && rect.bottom <= innerHeight && rect.right <= innerWidth;
  }), true, "Header control is reachable in the viewport after returning to the top.");
  await control.click();
};
const uploadSource = () => page.getByRole("button", { name: "Upload source", exact: true });
const retryConfirmation = () => page.getByRole("button", { name: "Retry confirmation", exact: true });
const uploadInput = () => page.locator("#clip-file");
const sourceFixture = () => ({ name: "fixture.mp4", mimeType: "video/mp4", buffer: fixtureFile("fixture.mp4") });
const selectSource = async () => {
  await uploadInput().setInputFiles(sourceFixture());
  await page.locator("#clip-client").fill("Fixture client");
  await check(() => !document.querySelector('.clip-transfer button[type="submit"]')?.disabled);
};
const reloadDashboard = async () => {
  await page.goto(`${base}/admin/dashboard`);
  await clip("gamma").getByRole("heading", { name: "1. Gamma", exact: true }).waitFor();
};
try {
  await page.goto(`${base}/admin/dashboard`);
  await page.getByRole("alert").filter({ hasText: "Fixture gallery outage." }).waitFor();
  galleryFailure = false;
  const initialItems = items;
  for (const id of [undefined, initialItems[1].id]) {
    items = [{ ...initialItems[0], id }, ...initialItems.slice(1)];
    await page.getByRole("button", { name: "Refresh gallery", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "Could not verify clip identities" }).waitFor();
    assert.equal(await page.locator("[data-gallery-slug]").count(), 0);
  }
  items = initialItems;
  console.log("PASS missing and duplicate IDs keep invalid gallery rows out of the editor");
  await page.getByRole("button", { name: "Refresh gallery", exact: true }).click();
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
  assert.equal(await clip("alpha").getByRole("link", { name: "Open public room" }).getAttribute("href"), "/?video=alpha");
  assert.equal(await clip("beta").locator('a[href="/?video=beta"]').count(), 0);
  assert.match(await clip("failed").getByRole("alert").innerText(), /Keep the original/);
  assert.doesNotMatch(await clip("failed").innerText(), /check progress|available after processing|Fixture encode failure/i);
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
  await clip("alpha").getByText("Media file URLs stay public.", { exact: false }).waitFor();
  assert.equal(await clip("alpha").locator('a[href="/?video=alpha"]').count(), 0);
  await page.getByRole("button", { name: /^All clips ·/ }).click();
  console.log("PASS save errors retain edits; archived clips warn about public media files");

  await clip("alpha").getByLabel("Title", { exact: true }).fill("Unsaved retained title");
  await page.getByRole("button", { name: "Media", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Fixture media inventory unavailable" }).waitFor();
  mediaFailure = false;
  await page.getByRole("button", { name: "Refresh Media", exact: true }).click();
  const media = page.getByRole("region", { name: "Media", exact: true });
  const unused = media.getByRole("article", { name: "Media: incoming/expired.mov", exact: true });
  await unused.waitFor();
  assert.equal(await unused.getByRole("button", { name: "Review permanent removal", exact: true }).isDisabled(), true);
  assert.equal(await media.getByRole("article", { name: "Media: Beta", exact: true }).locator('a[href="/?video=beta"]').count(), 0);
  assert.equal(await media.getByRole("article", { name: "Media: Gamma", exact: true }).getByRole("link", { name: "Open public room" }).getAttribute("href"), "/?video=gamma");
  assert.equal(await media.getByRole("article", { name: "Media: Beta", exact: true }).getByRole("button", { name: /removal|Delete/ }).count(), 0);
  assert.equal(await media.getByRole("article", { name: "Media: Processing clip", exact: true }).getByRole("button", { name: /removal|Delete/ }).count(), 0);
  assert.equal(await media.getByRole("article", { name: "Media: Failed clip", exact: true }).getByRole("button", { name: /removal|Delete/ }).count(), 0);
  assert.equal(await media.getByRole("article", { name: "Media: orphan", exact: true }).getByRole("button", { name: /removal|Delete/ }).count(), 0);
  if (process.env.DEXTERY_MEDIA_ENABLED === "true") {
    const shared = media.getByRole("region", { name: "Shared catalogue", exact: true });
    await shared.getByRole("button", { name: "Browse shared videos" }).press("Enter");
    await shared.getByRole("heading", { name: "shared-fixture.mp4" }).waitFor();
    assert.equal(sharedPreviewRequests, 0, "list does not sign or load previews");
    await shared.getByRole("button", { name: "Preview", exact: true }).press("Enter");
    const preview = shared.getByLabel("shared-fixture.mp4 preview");
    await preview.waitFor();
    assert.equal(await preview.evaluate(node => node.muted), true);
    await preview.evaluate(node => node.play());
    await check(() => document.querySelector('[aria-label="shared-fixture.mp4 preview"]').currentTime > 0,
      "shared catalogue previews the signed fixture HLS on demand");
    await page.screenshot({ path: join(artifacts, "shared-media-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 320, height: 800 });
    await check(() => document.documentElement.scrollWidth <= innerWidth, "shared catalogue fits 320px");
    await page.screenshot({ path: join(artifacts, "shared-media-mobile.png"), fullPage: true });
    await shared.getByRole("button", { name: "Close preview" }).click();
    assert.equal(await preview.count(), 0);
    expired = true;
    await shared.getByRole("button", { name: "Preview", exact: true }).click();
    await shared.getByRole("alert").filter({ hasText: "Sign in again" }).waitFor();
    assert.equal(await shared.getByText("Preparing preview…").count(), 0);
    expired = false;
    await shared.getByRole("button", { name: "Close preview" }).click();
    await shared.getByRole("searchbox", { name: "Search shared videos" }).fill("no match");
    await shared.getByRole("searchbox", { name: "Search shared videos" }).press("Enter");
    await shared.getByText("No shared videos found.", { exact: true }).waitFor();
    assert.equal(sharedPreviewRequests, 1);
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  await page.getByRole("button", { name: "Gallery", exact: true }).click();
  assert.equal(await clip("alpha").getByLabel("Title", { exact: true }).inputValue(), "Unsaved retained title");
  await clip("alpha").getByRole("button", { name: "Discard edits", exact: true }).click();
  await clickHeader("Add clip");
  await page.locator("#clip-title").fill("Temporary");
  await page.locator("#clip-title").fill("");
  await page.getByRole("button", { name: "Add clip", exact: true }).waitFor();
  await page.getByRole("button", { name: "Media", exact: true }).click();
  await unused.getByRole("button", { name: "Review permanent removal", exact: true }).click();
  await unused.getByLabel("Deletion confirmation").fill("yes");
  assert.equal(await unused.getByRole("button", { name: "Delete permanently", exact: true }).isDisabled(), true);
  await unused.getByRole("button", { name: "Cancel removal", exact: true }).click();
  assert.equal(mediaDeletes, 0);
  await unused.getByRole("button", { name: "Review permanent removal", exact: true }).click();
  await unused.getByLabel("Deletion confirmation").fill("DELETE expired.mov");
  await unused.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await media.getByRole("status").filter({ hasText: "permanently removed" }).waitFor();
  assert.equal(mediaDeletes, 1);
  await page.getByRole("button", { name: "Refresh Media", exact: true }).click();
  const uncertain = media.getByRole("article", { name: "Media: incoming/uncertain.mov", exact: true });
  await uncertain.getByRole("button", { name: "Review permanent removal", exact: true }).click();
  await uncertain.getByLabel("Deletion confirmation").fill("DELETE uncertain.mov");
  mediaDeleteFailure = true;
  await uncertain.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await media.getByRole("alert").filter({ hasText: "could not be verified" }).waitFor();
  assert.equal(mediaDeletes, 2);
  assert.equal(await uncertain.getByRole("button", { name: "Review permanent removal", exact: true }).isDisabled(), true);
  mediaDeleteFailure = false;
  missingReceipt = true;
  await page.getByRole("button", { name: "Refresh Media", exact: true }).click();
  await uncertain.getByRole("button", { name: "Review permanent removal", exact: true }).click();
  await uncertain.getByLabel("Deletion confirmation").fill("DELETE uncertain.mov");
  await uncertain.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await media.getByRole("alert").filter({ hasText: "Removal could not be verified." }).waitFor();
  assert.equal(mediaDeletes, 3);
  assert.equal(await uncertain.getByRole("button", { name: "Review permanent removal" }).isDisabled(), true);
  assert.equal(await media.getByText(/permanently removed/).count(), 0);
  missingReceipt = false;
  await page.screenshot({ path: join(artifacts, "media-desktop-light.png"), fullPage: true });
  await page.setViewportSize({ width: 320, height: 844 });
  await check(() => document.documentElement.scrollWidth <= innerWidth, "320px media and navigation have no horizontal overflow");
  await page.screenshot({ path: join(artifacts, "media-mobile-light.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "Gallery", exact: true }).click();
  console.log("PASS Media preserves edits, protects references/jobs, requires exact confirmation and blocks uncertain retries");

  reorderFailure = true;
  await clip("gamma").getByRole("button", { name: "Move gamma down", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Some moves may have saved" }).waitFor();
  await page.getByRole("button", { name: "Refresh gallery", exact: true }).click();
  await page.getByRole("button", { name: /^archived ·/ }).click();
  assert.equal(await page.locator("[data-gallery-slug]").count(), 2);
  assert.equal(await clip("alpha").locator(".clip-grip").isDisabled(), true);
  await page.getByRole("button", { name: /^All clips ·/ }).click();

  await clip("gamma").getByRole("button", { name: "Play preview for Gamma", exact: true }).click();
  await check(() => document.querySelector('[data-gallery-slug="gamma"] video')?.currentTime > 0, "generated HLS preview plays fixture media");
  await clip("gamma").getByRole("button", { name: "Stop preview", exact: true }).click();
  assert.equal(await clip("gamma").getByRole("link", { name: "Open poster" }).count(), 1);
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByLabel("Appearance", { exact: true }).selectOption("dark");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  assert.equal(await page.locator(".cms").getAttribute("data-cms-theme"), "dark");
  await page.screenshot({ path: join(artifacts, "gallery-desktop-dark.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(artifacts, "gallery-mobile-dark.png"), fullPage: true });
  await check(() => document.documentElement.scrollWidth <= innerWidth, "mobile gallery has no horizontal overflow");
  await page.setViewportSize({ width: 320, height: 844 });
  await clickHeader("Account");
  await check(() => document.documentElement.scrollWidth <= innerWidth, "320px Account tray has no horizontal overflow");
  await page.screenshot({ path: join(artifacts, "account-320-dark.png"), fullPage: true });
  await clickHeader("Close");
  await page.setViewportSize({ width: 390, height: 844 });

  await clickHeader("Add clip");
  await page.locator("#clip-file").setInputFiles({ name: "not-a-video.txt", mimeType: "text/plain", buffer: Buffer.from("fixture") });
  await page.getByRole("alert").filter({ hasText: "Choose a MOV or MP4" }).waitFor();
  await page.locator("#clip-file").setInputFiles({ name: "fixture.mp4", mimeType: "video/mp4", buffer: fixtureFile("fixture.mp4") });
  await page.getByRole("button", { name: "Upload source", exact: true }).waitFor();
  await check(() => !document.querySelector('.clip-transfer button[type="submit"]')?.disabled, "local metadata and source preview prepare upload");
  await page.locator("#clip-client").fill("Fixture client");
  await check(() => [...document.querySelectorAll(".clip-upload *")].filter(element => element.getClientRects().length).every(element => element.getBoundingClientRect().right <= innerWidth), "mobile upload controls stay inside the viewport");
  await page.screenshot({ path: join(artifacts, "upload-mobile-dark.png"), fullPage: true });
  await clickHeader("Gallery");
  assert.equal(await page.locator(".clip-upload").evaluate(node => Boolean(node.closest("[hidden][inert]"))), true);
  assert.equal(await uploadSource().count(), 0);
  await clickHeader("Add clip · In progress");
  assert.equal(await uploadInput().evaluate(input => input.files[0]?.name), "fixture.mp4");
  assert.equal(await page.locator("#clip-client").inputValue(), "Fixture client");

  await clickHeader("Account");
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  const decline = page.waitForEvent("dialog");
  const declined = signOut.click();
  const warning = await decline;
  assert.match(warning.message(), /selected source and unsaved upload details/);
  await warning.dismiss();
  await declined;
  assert.equal(signOutCalls, 0);
  const accept = page.waitForEvent("dialog");
  const accepted = signOut.click();
  await (await accept).accept();
  await accepted;
  await page.getByRole("alert").filter({ hasText: "Fixture sign-out unavailable" }).waitFor();
  assert.equal(signOutCalls, 1);
  assert.equal(await uploadInput().evaluate(input => input.files[0]?.name), "fixture.mp4");
  assert.equal(await uploadSource().isEnabled(), true);
  // Auth removes the local session even when the sign-out endpoint fails.
  await uploadSource().click();
  await page.getByRole("link", { name: "Sign in again (new tab)", exact: true }).waitFor();
  assert.equal(prepared, 0);
  assert.equal(await uploadInput().evaluate(input => input.files[0]?.name), "fixture.mp4");
  await page.evaluate(value => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  console.log("PASS mobile draft and native file survive tabs, failed sign-out and missing local auth");

  const uploaded = galleryItem({ slug: "fixture", title: "New upload", status: "processing" }, items.length);
  const uploadedMedia = media.getByRole("article", { name: "Media: New upload", exact: true });
  const readsBeforeLostConfirmation = inventoryReads;
  assert(readsBeforeLostConfirmation > 0, "Media was loaded before the upload.");
  await page.locator("#clip-title").fill(uploaded.title);
  uploadToCommit = uploaded;
  preparationHold = Promise.withResolvers();
  try {
    const sent = page.waitForRequest(request => request.url() === `${base}/api/admin/upload` && request.method() === "POST");
    await page.evaluate(() => {
      const form = document.querySelector(".clip-upload");
      const button = form.querySelector('button[type="submit"]');
      form.requestSubmit(button);
      form.requestSubmit(button);
      document.querySelector('button[title="Sign out"]').click();
      [...document.querySelectorAll(".cms-nav button")].find(button => button.textContent === "Gallery").click();
    });
    await sent;
    await check(() => [...document.querySelectorAll(".cms-nav button")].every(button => button.disabled));
    assert.equal(await page.getByRole("button", { name: "Gallery", exact: true }).isDisabled(), true);
    assert.equal(await signOut.isDisabled(), true);
    assert.equal(signOutCalls, 1);
    assert.equal(await uploadInput().isVisible(), true);
  } finally { preparationHold.resolve(); preparationHold = undefined; }
  await retryConfirmation().waitFor({ timeout: 20000 });
  assert.equal(prepared, 1);
  assert.equal(transferred, 1);
  assert.equal(confirmations, 3);
  assert(items.includes(uploaded), "The first PUT committed before its response was lost.");
  await clickHeader("Media");
  await uploadedMedia.waitFor({ timeout: 5000 });
  assert.equal(inventoryReads, readsBeforeLostConfirmation + 1);
  assert.equal(confirmations, 3, "Media rereads the inventory before any manual confirmation retry.");
  console.log("PASS lost upload confirmation refreshes the cached Media inventory on return");
  await clickHeader("Gallery");
  await clip("alpha").getByLabel("Title", { exact: true }).fill("Retained during upload retry");
  await clickHeader("Media");
  await page.getByRole("button", { name: "Refresh Media", exact: true }).click();
  await media.getByRole("status").filter({ hasText: "Finish edits and uploads before removing files." }).waitFor();
  assert.equal(await uncertain.getByRole("button", { name: "Review permanent removal", exact: true }).isDisabled(), true);
  await clickHeader(/Add clip · In progress/);
  await page.getByRole("button", { name: "Retry confirmation", exact: true }).waitFor();
  assert.equal(await page.locator("#clip-title").isDisabled(), true);
  confirmationResult = { status: 401, body: { error: "Fixture session expired." } };
  await retryConfirmation().click();
  await page.getByRole("link", { name: "Sign in again (new tab)", exact: true }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Sign in again (new tab)", exact: true }).getAttribute("target"), "_blank");
  assert.equal(new URL(page.url()).pathname, "/admin/dashboard");
  confirmationResult = { status: 200, body: { item: { slug: "different-clip" } } };
  await retryConfirmation().click();
  await page.getByText("The response did not confirm this clip.", { exact: true }).waitFor({ timeout: 20000 });
  await page.screenshot({ path: join(artifacts, "upload-confirmation-uncertain.png"), fullPage: true });
  confirmationResult = { status: 200, body: { item: uploaded } };
  const beforeUploadReads = inventoryReads;
  await retryConfirmation().click();
  await page.getByRole("button", { name: "Open gallery", exact: true }).waitFor();
  assert.equal(prepared, 1);
  assert.equal(transferred, 1);
  assert.equal(confirmations, 8);
  assert.deepEqual(confirmationsTokens, Array(8).fill("same-page-fixture-session"));
  assert.equal(uploadDeletes, 0);
  await page.getByRole("button", { name: "Open gallery", exact: true }).click();
  assert.equal(await clip("alpha").getByLabel("Title", { exact: true }).inputValue(), "Retained during upload retry");
  const rereadMedia = page.waitForResponse(response => response.url() === `${base}/api/admin/media` && response.request().method() === "GET");
  await clickHeader("Media");
  assert.equal((await rereadMedia).status(), 200);
  await uploadedMedia.waitFor({ timeout: 5000 });
  assert.equal(inventoryReads, beforeUploadReads + 1);
  await clickHeader("Gallery");
  await clip("alpha").getByRole("button", { name: "Discard edits", exact: true }).click();
  console.log("PASS lost, expired-auth and malformed confirmation responses retry one session without resending the source");

  await reloadDashboard();
  await page.waitForFunction(() => document.querySelector(".cms")?.dataset.cmsTheme === "dark");
  await clickHeader("Add clip");
  await selectSource();
  confirmationResult = { status: 400, body: { error: "Your upload session expired or is invalid." } };
  const beforeInvalid = confirmations;
  await uploadSource().click();
  await page.getByRole("alert").filter({ hasText: "Ask a site administrator to check the clip" }).waitFor();
  assert.equal(await retryConfirmation().isDisabled(), true);
  assert.equal(await uploadInput().isDisabled(), true);
  assert.equal(confirmations, beforeInvalid + 1);
  assert.equal(uploadDeletes, 0);

  await reloadDashboard();
  await clickHeader("Add clip");
  await selectSource();
  signingExpired = true;
  cleanupAcknowledged = false;
  await uploadSource().click();
  const cleanupAlert = page.getByRole("alert").filter({ hasText: "Cleanup could not be confirmed." });
  await cleanupAlert.waitFor();
  assert.match(await cleanupAlert.innerText(), /administrator/);
  assert.doesNotMatch(await page.locator(".clip-transfer").innerText(), /return here and retry|select Upload source again/i);
  assert.equal(uploadDeletes, 1);
  assert.equal(confirmations, beforeInvalid + 1);
  assert.equal(await uploadSource().isEnabled(), true);
  signingExpired = false;
  galleryFailure = true;
  confirmationResult = { status: 200, body: { item: uploaded } };
  const beforeNewSource = prepared;
  await uploadSource().click();
  await page.getByText(/Source confirmed, but the gallery could not be refreshed/).waitFor();
  assert.equal(await uploadSource().isDisabled(), true);
  assert.equal(prepared, beforeNewSource + 1);
  assert.equal(confirmations, beforeInvalid + 2);
  assert.equal(uploadDeletes, 1);
  galleryFailure = false;
  console.log("PASS unconfirmed transfer cleanup is reported, and a failed refresh keeps acknowledged confirmation");

  await reloadDashboard();
  await clickHeader("Add clip");
  await selectSource();
  await clickHeader("Gallery");
  expired = true;
  await page.getByRole("button", { name: "Refresh gallery", exact: true }).click();
  await page.getByText("Your local work is still here.", { exact: false }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/admin/dashboard");
  expired = false;
  await clickHeader("Add clip · In progress");
  assert.equal(await uploadInput().evaluate(input => input.files[0]?.name), "fixture.mp4");
  console.log("PASS expired upload sessions require reconciliation and unrelated auth expiry keeps local drafts");

  const reloadWarning = page.waitForEvent("dialog");
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  const beforeUnload = await reloadWarning;
  assert.equal(beforeUnload.type(), "beforeunload");
  await beforeUnload.dismiss();
  assert.equal(await uploadInput().evaluate(input => input.files[0]?.name), "fixture.mp4");

  const leavesDashboard = () => page.evaluate(() => { window.next.router.push("/"); });
  const partMatches = request => request.url() === `${base}/offline-part`;
  const uploadMatches = (request, method) => request.url() === `${base}/api/admin/upload` && request.method() === method;
  for (const stage of ["transfer", "confirmation"]) {
    if (stage === "transfer") transferHold = Promise.withResolvers();
    else {
      await reloadDashboard();
      await clickHeader("Add clip");
      await selectSource();
      await page.clock.install();
      confirmationHold = Promise.withResolvers();
    }
    const previous = confirmations;
    confirmationResult = { status: 503, body: { error: "Fixture confirmation response lost." } };
    const matchesStage = stage === "transfer" ? partMatches : request => uploadMatches(request, "PUT");
    const sent = page.waitForRequest(matchesStage);
    await uploadSource().click();
    await sent;
    const requestFailed = stage === "transfer" ? page.waitForEvent("requestfailed", { predicate: partMatches }) : null;
    const response = stage === "confirmation" ? page.waitForResponse(result => matchesStage(result.request())) : null;
    try {
      await leavesDashboard();
      await page.waitForURL(`${base}/`);
      await page.locator(".clip-upload").waitFor({ state: "detached" });
      await requestFailed;
    } finally {
      transferHold?.resolve();
      confirmationHold?.resolve();
      transferHold = undefined;
      confirmationHold = undefined;
    }
    if (response) {
      await (await response).finished();
      await page.clock.runFor(6000);
    }
    assert.equal(confirmations, previous + (stage === "confirmation" ? 1 : 0));
    assert.equal(uploadDeletes, 1);
  }
  console.log("PASS SPA teardown cancels active part IO without cleanup or retrying an admitted PUT");

  await reloadDashboard();
  await clickHeader("Media");
  const betaMedia = media.getByRole("article", { name: "Media: Beta", exact: true });
  await betaMedia.waitFor();
  assert.equal(await betaMedia.locator('a[href="/?video=beta"]').count(), 0);
  const readsBeforeReorder = inventoryReads;
  await clickHeader("Gallery");
  await page.getByRole("button", { name: "Refresh gallery", exact: true }).click();
  await clip("gamma").getByRole("button", { name: "Move gamma down" }).click();
  await clip("gamma").getByRole("heading", { name: "2. Gamma" }).waitFor();
  await clickHeader("Media");
  await betaMedia.waitFor();
  await clickHeader("Gallery");
  assert.equal(inventoryReads, readsBeforeReorder, "Refreshing unchanged clips or reordering must reuse the inventory.");
  const beta = clip("beta");
  const saveBeta = beta.getByRole("button", { name: "Save changes" });
  delaySave = true;
  await beta.getByLabel("Visibility").selectOption("published");
  await saveBeta.click();
  await beta.getByRole("alert").waitFor();
  await beta.getByLabel("Visibility").selectOption("archived");
  await saveBeta.click();
  await beta.getByText("Changes saved.").waitFor();
  finishDelayedSave();
  assert.equal(items.find(item => item.slug === "beta").status, "archived", "An older publish must not land after a corrective save.");
  await beta.getByLabel("Title", { exact: true }).fill("Beta revised");
  await beta.getByLabel("Visibility").selectOption("published");
  loseSaveResponse = true;
  await saveBeta.click();
  await beta.getByRole("alert").waitFor();
  const committed = items.find(item => item.slug === "beta");
  assert.equal(committed.status, "published");
  committed.client = "Another editor";
  committed.updated_at = nextVersion();
  await beta.getByLabel("Visibility").selectOption("archived");
  await saveBeta.click();
  await beta.getByText("Changes saved.").waitFor();
  assert.equal(items.find(item => item.slug === "beta").status, "archived");
  assert.equal(await beta.getByLabel("Client", { exact: true }).inputValue(), "Another editor");
  assert.equal(await beta.getByRole("link", { name: "Open public room" }).count(), 0);
  console.log("PASS retry after a lost save restores archived visibility and keeps concurrent edits");
  await clickHeader("Media");
  const revisedMedia = media.getByRole("article", { name: "Media: Beta revised" });
  await revisedMedia.waitFor();
  await clickHeader("Gallery");
  await beta.getByLabel("Visibility").selectOption("published");
  loseSaveResponse = true;
  await saveBeta.click();
  await beta.getByRole("alert").waitFor();
  await clickHeader("Media");
  await revisedMedia.locator('a[href="/?video=beta"]').waitFor({ timeout: 5000 });
  await clickHeader("Gallery");
  await beta.getByLabel("Visibility").selectOption("archived");
  await saveBeta.click();
  await beta.getByText("Changes saved.").waitFor();
  await clickHeader("Media");
  await revisedMedia.getByText("archived", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await revisedMedia.locator('a[href="/?video=beta"]').count(), 0);
  await clickHeader("Gallery");
  await beta.getByLabel("Visibility").selectOption("published");
  loseSaveResponse = true;
  await saveBeta.click();
  await beta.getByRole("alert").waitFor();
  await beta.getByLabel("Visibility").selectOption("archived");
  assert.equal(await saveBeta.isEnabled(), true, "Returning to the old value must still allow reconciliation.");
  await clip("gamma").getByLabel("Title", { exact: true }).fill("Unrelated draft");
  const discard = beta.getByRole("button", { name: "Discard edits" });
  galleryFailure = true;
  await discard.click();
  await discard.waitFor();
  await beta.getByRole("alert").waitFor();
  assert.equal(await beta.getByLabel("Visibility").inputValue(), "archived");
  galleryFailure = false;
  await discard.click();
  await beta.getByText("Unsaved edits discarded.").waitFor();
  assert.equal(await beta.getByLabel("Visibility").inputValue(), "published");
  assert.equal(await clip("gamma").getByLabel("Title", { exact: true }).inputValue(), "Unrelated draft");
  await clickHeader("Media");
  await media.getByRole("article", { name: "Media: Beta revised" }).locator('a[href="/?video=beta"]').waitFor({ timeout: 5000 });
  await clickHeader("Gallery");
  const betaTitle = beta.getByLabel("Title", { exact: true });
  const savedBetaTitle = await betaTitle.inputValue();
  await betaTitle.fill("Rejected title");
  committed.title = "Current title from another editor";
  committed.updated_at = nextVersion();
  assert.equal(await submitClip("beta"), 412);
  await beta.getByRole("alert").waitFor();
  assert.equal(await betaTitle.inputValue(), "Rejected title");
  await betaTitle.fill(savedBetaTitle);
  await beta.getByLabel("Client", { exact: true }).fill("Only client changed");
  assert.equal(await submitClip("beta"), 200);
  await beta.getByText("Changes saved.").waitFor();
  assert.equal(committed.title, "Current title from another editor");
  assert.equal(await betaTitle.inputValue(), committed.title);
  assert.equal(committed.client, "Only client changed");
  assert.deepEqual(saveAttempts.at(-1).values, { client: "Only client changed" });
  console.log("PASS reverting a rejected title before a client-only save preserves the server title");

  const gamma = items.find(item => item.slug === "gamma");
  gamma.status = "archived";
  gamma.client = "Updated in another tab";
  gamma.updated_at = nextVersion();
  await clip("gamma").getByLabel("Title", { exact: true }).fill("New title");
  assert.equal(await submitClip("gamma"), 412);
  await clip("gamma").getByRole("alert").filter({ hasText: "The clip changed." }).waitFor();
  assert.equal(await clip("gamma").getByLabel("Title", { exact: true }).inputValue(), "New title");
  await clip("gamma").getByRole("button", { name: "Save changes" }).click();
  await clip("gamma").getByText("Changes saved.").waitFor();
  assert.equal(await clip("gamma").locator(".clip-state").textContent(), "archived");
  assert.equal(await clip("gamma").getByLabel("Client", { exact: true }).inputValue(), gamma.client);
  await clip("gamma").getByLabel("Title", { exact: true }).fill("Keep this edit");
  await clickHeader("Add clip");
  await selectSource();
  const beforeConflict = confirmations;
  confirmationResult = { status: 409, body: { error: "A clip with that slug already exists." } };
  await uploadSource().click();
  await page.getByRole("alert").filter({ hasText: "Ask a site administrator to check the clip" }).waitFor();
  assert.equal(await retryConfirmation().isDisabled(), true);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Discard draft" }).click();
  assert.equal(await uploadInput().isEnabled(), true);
  assert.equal(await uploadInput().inputValue(), "");
  assert.equal(confirmations, beforeConflict + 1);
  assert.equal(uploadDeletes, 1);
  await clickHeader("Gallery");
  assert.equal(await clip("gamma").getByLabel("Title", { exact: true }).inputValue(), "Keep this edit");
  console.log("PASS stale metadata saves preserve another editor's changes; a conflict can be dismissed without losing edits");

  const processing = clip("processing");
  await processing.getByLabel("Title", { exact: true }).fill("Deleted clip draft");
  items = items.filter(item => item.slug !== "processing");
  assert.equal(await submitClip("processing"), 412);
  await processing.getByRole("alert").waitFor();
  const beforeDiscard = saveAttempts.length;
  await processing.getByRole("button", { name: "Discard edits", exact: true }).click();
  await processing.waitFor({ state: "detached" });
  assert.equal(saveAttempts.length, beforeDiscard);
  assert.equal(await clip("gamma").getByLabel("Title", { exact: true }).inputValue(), "Keep this edit");
  console.log("PASS a deleted processing clip can be discarded without a write or loss of unrelated edits");

  const alpha = clip("alpha");
  const originalAlpha = items.find(item => item.slug === "alpha");
  const alphaTitle = alpha.getByLabel("Title", { exact: true });
  await alphaTitle.fill("Old clip draft");
  originalAlpha.updated_at = nextVersion();
  assert.equal(await submitClip("alpha"), 412);
  await alpha.getByRole("alert").waitFor();
  const replacement = galleryItem({ slug: "alpha", title: "Same-slug replacement", status: "archived" }, originalAlpha.sort_order);
  items = items.map(item => item.id === originalAlpha.id ? replacement : item);
  const beforeRetry = saveAttempts.length;
  const lookup = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/admin/gallery" && url.searchParams.get("id") === String(originalAlpha.id);
  });
  await alpha.getByRole("button", { name: "Save changes", exact: true }).click();
  assert.deepEqual(await (await lookup).json(), { item: null });
  await alpha.getByRole("alert").filter({ hasText: "The original clip is gone." }).waitFor();
  assert.equal(saveAttempts.length, beforeRetry, "Retry must stop when its original row is missing.");
  assert.equal(replacement.title, "Same-slug replacement");
  assert.equal(await alphaTitle.inputValue(), "Old clip draft");
  assert(await alpha.getByRole("button", { name: "Save changes" }).isDisabled());
  await alpha.getByRole("button", { name: "Discard edits" }).click();
  await alpha.waitFor({ state: "detached" });
  await clip("gamma").getByRole("button", { name: "Discard edits" }).click();
  await page.getByRole("button", { name: "Refresh gallery", exact: true }).click();
  await alpha.getByRole("heading", { name: /Same-slug replacement/ }).waitFor();
  console.log("PASS retry by row ID cannot patch a replacement that reuses the slug");

  await page.goto(`${base}/admin/dashboard`);
  await clip("gamma").waitFor();
  expired = true;
  await page.getByRole("button", { name: "Refresh gallery", exact: true }).click();
  await page.getByRole("heading", { name: "Sign in", exact: true }).waitFor();
  await page.getByRole("alert").filter({ hasText: "Your session ended" }).waitFor();
  await page.screenshot({ path: join(artifacts, "login-mobile.png"), fullPage: true });
  assert.equal(errors.length, 0, errors.join("\n"));
  assert.deepEqual(unexpected, [], `Blocked unexpected external requests: ${unexpected.join(", ")}`);
  console.log("PASS admin sign-in, themes, mobile layout and browser errors");
} finally {
  await browser.close();
}
if (process.env.DEX_EVIDENCE_DIR) console.log("DEX_COMPLETE " + JSON.stringify({ id: "burial.cms" }));
