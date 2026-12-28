import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.CMS_TEST_BASE_URL;
const artifacts = process.env.CMS_BROWSER_RUN_ARTIFACTS;
const mediaDirectory = process.env.CMS_BROWSER_MEDIA_FIXTURES;
assert(base && ["127.0.0.1", "localhost"].includes(new URL(base).hostname));
assert(artifacts && mediaDirectory, "Run through npm run test:e2e.");
const browser = await chromium.launch({ headless: true });
const results = { cases: [], errors: [], unexpected: [] };
const session = {
  access_token: `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, sub: "adoption-fixture" })).toString("base64url")}.fixture`,
  refresh_token: "fixture-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600,
  expires_in: 3600, token_type: "bearer", user: { id: "adoption-fixture", app_metadata: { bur1alrites_admin: true } },
};
const items = ["alpha", "processing", "failed"].map((slug, index) => ({
  id: 101 + index, slug, title: slug === "alpha" ? "Alpha" : slug, extension: "mp4", width: 320, height: 180,
  client: "Fixture client", type: "clip", year: "2026", sort_order: index,
  updated_at: "2026-12-27T10:12:00.123456+00:00",
  status: index === 0 ? "published" : slug, processing_error: slug === "failed" ? "Synthetic failure" : null,
}));
const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const galleryPayload = url => {
  const id = url.searchParams.get("id");
  return id === null ? { items } : { item: items.find(item => String(item.id) === id) ?? null };
};
function deferred() {
  let resolve;
  const promise = new Promise(value => { resolve = value; });
  return { promise, resolve };
}
async function context(authenticated = true) {
  const value = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce", deviceScaleFactor: 1 });
  if (authenticated) await value.addInitScript(token => {
    if (!["127.0.0.1", "localhost"].includes(location.hostname)) return;
    localStorage.setItem("sb-127-auth-token", JSON.stringify(token));
    localStorage.setItem("dextery.cms.theme.v1", "light");
  }, session);
  value.on("page", page => page.on("pageerror", error => results.errors.push(error.message)));
  return value;
}
async function fallback(route) {
  const url = new URL(route.request().url());
  if (url.hostname === "cms-media.invalid" && url.pathname.endsWith(".jpg")) {
    return route.fulfill({ contentType: "image/jpeg", body: await readFile(join(mediaDirectory, "poster.jpg")) });
  }
  if (url.origin === base) return route.continue();
  if (url.hostname === "va.vercel-scripts.com") return route.fulfill({ contentType: "application/javascript", body: "" });
  results.unexpected.push(url.origin);
  return route.abort();
}
async function box(locator) {
  const rect = await locator.boundingBox();
  assert(rect && rect.width > 0 && rect.height > 0);
  return rect;
}
function stable(before, during, dimensions = ["x", "y", "width", "height"]) {
  for (const key of dimensions) assert(Math.abs(before[key] - during[key]) <= 1, `${key} moved: ${before[key]} → ${during[key]}`);
}
async function enabled(locator) {
  await locator.waitFor();
  await locator.page().waitForFunction(node => !node.disabled, await locator.elementHandle());
}

try {
  const loginContext = await context(false);
  let authRequests = 0, logoutRequests = 0, mode = "rejected";
  const authResponse = deferred();
  await loginContext.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/auth/v1/token") {
      authRequests++;
      const data = route.request().postDataJSON();
      assert.equal(data.email, "editor@example.invalid");
      assert.equal(data.password, "synthetic-password");
      if (mode === "rejected") {
        await authResponse.promise;
        return json(route, { msg: "Synthetic rejected login." }, 400);
      }
      return json(route, session);
    }
    if (url.pathname === "/auth/v1/logout") { logoutRequests++; return json(route, {}); }
    if (url.pathname === "/api/admin/me") return mode === "denied" ? json(route, { error: "Synthetic membership denied." }, 403) : json(route, { ok: true });
    if (url.pathname === "/api/admin/gallery") return json(route, galleryPayload(url));
    return fallback(route);
  });
  const login = await loginContext.newPage();
  await login.goto(`${base}/admin?next=/admin/dashboard?fixture=destination`);
  await login.getByLabel("Email", { exact: true }).fill("editor@example.invalid");
  await login.getByLabel("Password", { exact: true }).fill("synthetic-password");
  const submit = login.locator('.cms-login button[type="submit"]');
  const idle = await box(submit);
  await login.locator(".cms-login form").evaluate(form => {
    const button = form.querySelector('button[type="submit"]');
    form.requestSubmit(button);
    form.requestSubmit(button);
  });
  await login.getByRole("button", { name: "Signing in…", exact: true }).waitFor();
  assert.equal(await submit.getAttribute("aria-busy"), "true");
  assert.equal(await submit.getAttribute("aria-disabled"), "true");
  assert.equal(await submit.locator("svg").count(), 1, "Arrow remains visible during auth.");
  assert.equal(await submit.locator("svg").isVisible(), true);
  stable(idle, await box(submit));
  await login.keyboard.press("Enter");
  await submit.dispatchEvent("click");
  authResponse.resolve();
  await login.getByRole("alert").filter({ hasText: "Synthetic rejected login." }).waitFor();
  await enabled(submit);
  assert.equal(authRequests, 1, "Same-task submits and pending Enter/click produce one auth attempt.");
  assert.equal(await login.getByLabel("Password", { exact: true }).inputValue(), "synthetic-password");
  results.cases.push({ name: "login same-task/pending guard, arrow, geometry, rejection retention", authRequests });
  mode = "denied";
  await submit.click();
  await login.getByRole("alert").filter({ hasText: "Synthetic membership denied." }).waitFor();
  await enabled(submit);
  assert.equal(logoutRequests, 1, "Unauthorized identity is signed out.");
  assert.equal(new URL(login.url()).pathname, "/admin");
  results.cases.push({ name: "login membership rejection signs out", logoutRequests });
  mode = "allowed";
  await submit.click();
  await login.waitForURL(url => url.pathname === "/admin/dashboard" && url.search === "?fixture=destination");
  await login.locator('[data-gallery-slug="alpha"]').waitFor();
  assert.equal(authRequests, 3, "The lock releases after each rejected outcome.");
  results.cases.push({ name: "login success preserves guarded destination", authRequests });
  await loginContext.close();

  const editorContext = await context();
  await editorContext.addInitScript(() => {
    const create = document.createElement.bind(document);
    document.createElement = (name, options) => {
      const node = create(name, options);
      if (name === "video") {
        let handler;
        Object.defineProperty(node, "onloadedmetadata", { configurable: true, get: () => handler, set: value => { handler = value; } });
        node.addEventListener("loadedmetadata", event => {
          if (window.fixtureHoldMetadata) window.fixtureReleaseMetadata = () => handler?.call(node, event);
          else handler?.call(node, event);
        });
      }
      return node;
    };
  });
  let saveRequests = 0, prepared = 0, transferred = 0, confirmations = 0;
  let saveResponse, refreshResponse, uploadedItem;
  const prepareResponse = deferred(), partResponse = deferred(), confirmResponse = deferred(), retryResponse = deferred();
  const sessions = [];
  await editorContext.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === "/api/admin/gallery" && request.method() === "GET") {
      if (refreshResponse) await refreshResponse.promise;
      return json(route, galleryPayload(url));
    }
    if (url.pathname === "/api/admin/gallery/alpha" && request.method() === "PATCH") {
      saveRequests++;
      const { expectedId, expectedUpdatedAt, status } = request.postDataJSON();
      const item = items.find(row => row.slug === "alpha" && row.id === expectedId && row.updated_at === expectedUpdatedAt);
      if (!item) return json(route, { error: "Clip changed." }, 412);
      assert.equal(status, "archived");
      await saveResponse.promise;
      return json(route, { error: "Synthetic save refused. Edits retained." }, 409);
    }
    if (url.pathname === "/api/admin/upload") {
      const data = request.postDataJSON();
      if (request.method() === "POST") {
        prepared++;
        assert.equal(data.width, 320);
        assert.equal(data.height, 180);
        uploadedItem = { ...items[0], id: 104, slug: data.slug, title: data.title, client: data.client, sort_order: items.length, status: "processing" };
        await prepareResponse.promise;
        return json(route, { session: "adoption-same-session", partCount: 1, partSize: 32 * 1024 ** 2 });
      }
      if (request.method() === "PATCH") return json(route, { parts: [{ partNumber: 1, url: `${base}/adoption-part` }] });
      if (request.method() === "PUT") {
        confirmations++;
        sessions.push(data.session);
        if (confirmations === 1) await confirmResponse.promise;
        if (confirmations <= 3) return json(route, { error: "Synthetic lost confirmation response." }, 503);
        await retryResponse.promise;
        items.push(uploadedItem);
        return json(route, { item: uploadedItem });
      }
    }
    if (url.pathname === "/adoption-part") {
      transferred++;
      await partResponse.promise;
      return route.fulfill({ status: 200, headers: { ETag: '"fixture-part"' } });
    }
    return fallback(route);
  });
  const page = await editorContext.newPage();
  await page.goto(`${base}/admin/dashboard`);
  const alpha = page.locator('[data-gallery-slug="alpha"]');
  await alpha.waitFor();
  const visibility = alpha.getByLabel("Visibility", { exact: true });
  assert.equal(await visibility.locator("..").getAttribute("class"), "cms-select");
  assert.equal(await visibility.locator("..").locator("svg").count(), 1);
  await alpha.locator("label").filter({ hasText: /^Visibility$/ }).click();
  assert.equal(await visibility.evaluate(node => document.activeElement === node), true);
  await visibility.press("a");
  await visibility.press("Tab");
  assert.equal(await visibility.inputValue(), "archived");
  for (const slug of ["processing", "failed"]) {
    const field = page.locator(`[data-gallery-slug="${slug}"]`).getByLabel("Visibility", { exact: true });
    assert.equal(await field.isDisabled(), true);
    assert.equal(await field.evaluate(node => node.readOnly), true);
    if (slug === "processing") {
      assert.equal(await field.evaluate(node => document.getElementById(node.getAttribute("aria-describedby")).textContent), "Select Refresh gallery to check progress.");
    } else {
      assert.equal(await field.inputValue(), "Processing failed");
      assert.equal(await field.getAttribute("aria-describedby"), null);
    }
  }
  for (const theme of ["light", "dark"]) for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
    await page.locator(".cms").evaluate((node, value) => { node.dataset.cmsTheme = value; }, theme);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await alpha.getByLabel("Title", { exact: true }).fill("");
    assert.equal(await alpha.getByRole("button", { name: "Save changes", exact: true }).isDisabled(), true);
    await alpha.getByLabel("Title", { exact: true }).fill("Synthetic retained title");
    await visibility.selectOption("archived");
    await alpha.locator("form").evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    const scroll = await page.evaluate(() => scrollY);
    const save = alpha.locator('button[type="submit"]'), discard = alpha.getByRole("button", { name: "Discard edits", exact: true });
    const before = await box(save), neighbour = await box(discard);
    saveResponse = deferred();
    const previous = saveRequests;
    await alpha.locator("form").evaluate(form => {
      const button = form.querySelector('button[type="submit"]');
      form.requestSubmit(button);
      form.requestSubmit(button);
    });
    await alpha.getByRole("button", { name: "Saving…", exact: true }).waitFor();
    assert.equal(await save.getAttribute("aria-busy"), "true");
    await page.evaluate(top => window.scrollTo({ top, behavior: "instant" }), scroll);
    const during = await box(save);
    stable(before, during);
    stable(neighbour, await box(discard));
    saveResponse.resolve();
    await alpha.getByRole("alert").filter({ hasText: "Synthetic save refused." }).waitFor();
    assert.equal(saveRequests - previous, 1);
    assert.equal(await alpha.getByLabel("Title", { exact: true }).inputValue(), "Synthetic retained title");
    assert.equal(await visibility.inputValue(), "archived");
    assert.equal(await alpha.locator(".clip-state").textContent(), "published");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    results.cases.push({ name: `gallery select/invalid/one save/pending geometry/rejection ${width} ${theme}`, before, during });
    await discard.click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.getByRole("button", { name: "Add clip", exact: true }).click();
  const upload = page.locator('.clip-transfer button[type="submit"]');
  const originalWidth = (await box(upload)).width;
  const phases = {};
  async function phase(name, busy = true) {
    await page.getByRole("button", { name, exact: true }).waitFor();
    const rect = await box(upload);
    stable({ width: originalWidth }, rect, ["width"]);
    assert.equal(await upload.getAttribute("aria-busy"), busy ? "true" : null);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    phases[name] = rect.width;
  }
  await page.locator("#clip-client").fill("Synthetic fixture client");
  await page.evaluate(() => { window.fixtureHoldMetadata = true; window.fixtureFileNode = document.querySelector("#clip-file"); });
  const filename = "synthetic-archival-master-with-a-very-long-filename-for-responsive-controls.mp4";
  await page.locator("#clip-file").setInputFiles({ name: filename, mimeType: "video/mp4", buffer: await readFile(join(mediaDirectory, "fixture.mp4")) });
  await phase("Reading source…");
  await page.waitForFunction(() => typeof window.fixtureReleaseMetadata === "function");
  await page.evaluate(() => { window.fixtureHoldMetadata = false; window.fixtureReleaseMetadata(); });
  await enabled(page.getByRole("button", { name: "Upload source", exact: true }));
  await phase("Upload source", false);
  await upload.click();
  await phase("Uploading…");
  prepareResponse.resolve();
  await page.waitForRequest(request => new URL(request.url()).pathname === "/adoption-part");
  await phase("Uploading…");
  partResponse.resolve();
  await phase("Confirming…");
  confirmResponse.resolve();
  await page.getByRole("button", { name: "Retry confirmation", exact: true }).waitFor({ timeout: 15000 });
  await phase("Retry confirmation", false);
  assert.equal(confirmations, 3);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.getByRole("button", { name: "Gallery", exact: true }).click();
  await page.getByRole("button", { name: "Add clip · In progress", exact: true }).click();
  assert.equal(await page.locator("#clip-file").evaluate(node => node === window.fixtureFileNode), true);
  assert.equal(await page.locator("#clip-file").evaluate(node => node.files[0].name), filename);
  assert.equal(await page.locator("#clip-title").isDisabled(), true);
  refreshResponse = deferred();
  await page.getByRole("button", { name: "Retry confirmation", exact: true }).click();
  await phase("Confirming…");
  retryResponse.resolve();
  await phase("Refreshing gallery…");
  assert.equal(await page.getByRole("button", { name: "Open gallery", exact: true }).isDisabled(), true);
  refreshResponse.resolve();
  await enabled(page.getByRole("button", { name: "Open gallery", exact: true }));
  await phase("Upload source", false);
  assert.deepEqual({ prepared, transferred, confirmations }, { prepared: 1, transferred: 1, confirmations: 4 });
  assert.deepEqual(sessions, Array(4).fill("adoption-same-session"));
  results.cases.push({ name: "upload all pending stages, long source, mounted retention and no retransmission", phases, prepared, transferred, confirmations });
  await editorContext.close();
  assert.deepEqual(results.errors, []);
  assert.deepEqual(results.unexpected, []);
  console.log(`PASS ${results.cases.length} CMS adoption cases: login guard/outcomes, bound select, stable pending actions and same-session upload retry.`);
} finally {
  try {
    await writeFile(join(artifacts, "cms-adoption-results.json"), JSON.stringify(results, null, 2) + "\n");
  } finally {
    await browser.close();
  }
}
if (process.env.DEX_EVIDENCE_DIR) console.log("DEX_COMPLETE " + JSON.stringify({ id: "burial.adoption" }));
