import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, devices } from "playwright";

const base = process.env.CMS_TEST_BASE_URL;
const artifacts = process.env.CMS_BROWSER_ARTIFACTS;
assert(base && ["127.0.0.1", "localhost"].includes(new URL(base).hostname), "Public tests require the local fixture runner.");
assert(artifacts, "Run test:e2e to generate local fixtures first.");
const browser = await chromium.launch({ headless: true });
const unexpected = [];
const errors = [];

async function context(options) {
  const result = await browser.newContext({ reducedMotion: "reduce", ...options });
  await result.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === base) return route.continue();
    if (url.hostname === "cms-media.invalid") {
      let name, contentType;
      if (url.pathname.endsWith(".jpg")) { name = "poster.jpg"; contentType = "image/jpeg"; }
      else if (url.pathname.endsWith(".m3u8")) { name = "playback.m3u8"; contentType = "application/vnd.apple.mpegurl"; }
      else if (/\/playback\d+\.ts$/.test(url.pathname)) { name = url.pathname.split("/").pop(); contentType = "video/mp2t"; }
      if (name) return route.fulfill({
        contentType, body: await readFile(join(artifacts, name)), headers: { "access-control-allow-origin": "*" },
      });
    }
    if (url.hostname === "va.vercel-scripts.com") return route.fulfill({ contentType: "application/javascript", body: "" });
    unexpected.push(url.origin);
    return route.abort();
  });
  return result;
}

try {
  const mobile = await context(devices["Pixel 7"]);
  const page = await mobile.newPage();
  page.on("pageerror", error => errors.push(error.message));
  const requests = [];
  page.on("request", request => {
    if (request.url().includes("cms-media.invalid") && /\.(m3u8|ts|m4s|mp4)(?:\?|$)/.test(request.url())) requests.push(request.url());
  });
  await page.goto(base);
  const play = page.getByRole("button", { name: /^Play Alpha,/ });
  await play.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  assert.deepEqual(requests, [], "Mobile cards do not request video before tap (hero is reduced-motion-disabled in this fixture).");
  await play.click();
  await page.waitForFunction(() => document.querySelector("#portfolio-gallery video")?.currentTime > 0);
  assert(requests.some(url => url.endsWith(".m3u8")), "Mobile tap attaches the fixture HLS player.");
  await page.getByRole("button", { name: /^Pause Alpha,/ }).click();
  assert.equal(await page.getByRole("button", { name: /^Play Alpha,/ }).getAttribute("aria-pressed"), "false");
  await mobile.close();

  const desktop = await context({ viewport: { width: 1440, height: 1000 } });
  const direct = await desktop.newPage();
  direct.on("pageerror", error => errors.push(error.message));
  await direct.goto(`${base}/?video=alpha`);
  await direct.getByRole("dialog", { name: /^Alpha,/ }).waitFor();
  await direct.keyboard.press("Escape");
  await direct.getByRole("dialog").waitFor({ state: "detached" });
  await direct.getByRole("button", { name: /^Open Alpha,/ }).click();
  await direct.getByRole("dialog", { name: /^Alpha,/ }).waitFor();
  await direct.getByRole("button", { name: "Close", exact: true }).click();
  await direct.getByRole("dialog").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, [], `Unexpected external requests: ${unexpected.join(", ")}`);
  console.log("PASS mobile intent-only HLS, fixture playback, lazy direct-link room, close and reopen.");
} finally {
  await browser.close();
}
