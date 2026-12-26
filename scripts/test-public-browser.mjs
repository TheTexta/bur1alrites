import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, devices } from "playwright";

const base = process.env.CMS_TEST_BASE_URL;
const mediaDirectory = process.env.CMS_BROWSER_MEDIA_FIXTURES;
assert(base && ["127.0.0.1", "localhost"].includes(new URL(base).hostname), "Public tests require the local fixture runner.");
assert(mediaDirectory, "Run test:e2e to generate local fixtures first.");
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
        contentType, body: await readFile(join(mediaDirectory, name)), headers: { "access-control-allow-origin": "*" },
      });
    }
    if (url.hostname === "va.vercel-scripts.com") return route.fulfill({ contentType: "application/javascript", body: "" });
    unexpected.push(url.origin);
    return route.abort();
  });
  return result;
}

try {
  // Reduced motion removes the canvas, and programmatic scrolling bypasses touch chaining.
  const animated = await context({ ...devices["Pixel 7"], reducedMotion: "no-preference" });
  const hero = await animated.newPage();
  hero.on("pageerror", error => errors.push(error.message));
  await hero.goto(base);
  await hero.locator(".webgl-viewport canvas").waitFor();
  const firstCard = hero.locator("#portfolio-gallery article").first();
  assert(await firstCard.evaluate(card => card.getBoundingClientRect().top >= innerHeight));
  const session = await animated.newCDPSession(hero);
  const { width, height } = hero.viewportSize();
  for (let step = 0; step <= 12; step++) {
    await session.send("Input.dispatchTouchEvent", {
      type: step === 0 ? "touchStart" : "touchMove",
      touchPoints: [{ x: width / 2, y: height * (0.8 - step * 0.05) }],
    });
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await hero.waitForFunction(() => document.querySelector("#portfolio-gallery article").getBoundingClientRect().top < innerHeight, null, { timeout: 5000 });
  await animated.close();
  console.log("PASS mobile hero swipe reached the gallery.");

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
if (process.env.DEX_EVIDENCE_DIR) console.log("DEX_COMPLETE " + JSON.stringify({ id: "burial.public" }));
