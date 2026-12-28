import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, devices } from "playwright";

const base = process.env.CMS_TEST_BASE_URL;
const mediaDirectory = process.env.CMS_BROWSER_MEDIA_FIXTURES;
assert(base && ["127.0.0.1", "localhost"].includes(new URL(base).hostname), "Public tests require the local fixture runner.");
assert(mediaDirectory, "Run test:e2e to generate local fixtures first.");
const browser = await chromium.launch({ channel: "chromium", headless: true });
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

async function waitForRenderedFrame(page, stage, expected, region) {
  const { width, height } = page.viewportSize();
  const clip = region ?? { x: width / 2 - 50, y: height / 2 - 50, width: 100, height: 100 };
  const threshold = { poster: 0.9, video: 0.2, focus: 0.75 }[expected];
  const deadline = performance.now() + 10_000;
  let coverage;
  do {
    const screenshot = await page.screenshot({ clip, scale: "css" });
    coverage = await page.evaluate(async png => {
      const bytes = Uint8Array.from(atob(png), character => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      image.close();
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let magenta = 0;
      let blue = 0;
      const focusColumns = new Uint16Array(canvas.width);
      for (let i = 0; i < data.length; i += 4) {
        const red = data[i], green = data[i + 1], blueChannel = data[i + 2];
        if (red > 230 && green < 50 && blueChannel > 230) magenta++;
        if (blueChannel > 120 && blueChannel > red + 40 && blueChannel > green + 40) blue++;
        if (red > 75 && red < 160 && green > 155 && green < 230 && blueChannel > 220) {
          focusColumns[(i / 4) % canvas.width]++;
        }
      }
      const pixels = data.length / 4;
      return { poster: magenta / pixels, video: blue / pixels, focus: Math.max(...focusColumns) / canvas.height };
    }, screenshot.toString("base64"));
    if (coverage[expected] >= threshold) return;
  } while (performance.now() < deadline);
  assert.fail(`${stage}: expected the rendered ${expected}; pixel coverage was ${JSON.stringify(coverage)}`);
}

async function checkRoomPosterOnRetry(page) {
  const headers = { "access-control-allow-origin": "*" };
  const initialLoad = Promise.withResolvers();
  const failSegment = Promise.withResolvers();
  const retryLoad = Promise.withResolvers();
  const manifestUrl = /\/streams\/gamma\/master\.m3u8(?:\?|$)/;
  const manifest = await readFile(join(mediaDirectory, "playback.m3u8"), "utf8");
  const failingManifest = manifest.replace("#EXT-X-ENDLIST", "#EXTINF:2.000,\nplayback1.ts\n#EXT-X-ENDLIST");
  let retrying = false;
  await page.route(/\/posters\/gamma\.jpg(?:\?|$)/, route => route.fulfill({
    headers, contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#ff00ff"/></svg>',
  }));
  await page.route(manifestUrl, async route => {
    if (retrying) {
      await retryLoad.promise;
      return route.fallback();
    }
    await initialLoad.promise;
    return route.fulfill({ headers, contentType: "application/vnd.apple.mpegurl", body: failingManifest });
  });
  await page.route(/\/streams\/gamma\/playback1\.ts(?:\?|$)/, async route => {
    await failSegment.promise;
    return route.fulfill({ headers, status: 404 });
  });

  await page.goto(`${base}/?video=gamma`);
  const room = page.getByRole("dialog", { name: /^Gamma,/ });
  await room.locator("canvas").waitFor();
  await waitForRenderedFrame(page, "Before the first frame", "poster");
  initialLoad.resolve();
  await page.waitForFunction(() => document.querySelector("dialog video")?.currentTime > 0.2);
  await waitForRenderedFrame(page, "Before the segment failure", "video");

  failSegment.resolve();
  const retry = room.getByRole("button", { name: "Retry video" });
  await retry.waitFor({ timeout: 45_000 });
  retrying = true;
  await Promise.all([page.waitForRequest(manifestUrl), retry.click()]);
  await waitForRenderedFrame(page, "While retry is waiting for its first frame", "poster");
  retryLoad.resolve();
  await page.waitForFunction(() => document.querySelector("dialog video")?.currentTime > 0.2);
  await waitForRenderedFrame(page, "After retry resumes playback", "video");
}

async function openDesktopGallery(page) {
  await page.goto(base);
  await page.waitForFunction(() => window.__getSceneQualityTelemetry?.().videos.hero?.mediaTime > 0);
  const alpha = page.getByRole("button", { name: /^Open Alpha,/ });
  await alpha.evaluate(button => button.scrollIntoView({ block: "center" }));
  await page.waitForFunction(() => window.__rise?.scrollY === window.scrollY && window.scrollY > 0);
  return alpha;
}

async function checkFocusEdge(page, button) {
  const { x, y, width, height } = await button.boundingBox();
  await waitForRenderedFrame(page, "Focused gallery card", "focus", {
    x: x + width * 0.6, y: y + height / 4, width: width * 0.4 - 4, height: 60,
  });
}

async function checkGalleryFocus(page) {
  await page.addInitScript(() => {
    window.detachedPlayCalls = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!this.isConnected) window.detachedPlayCalls.push(this);
      return play.call(this);
    };
  });
  const alpha = await openDesktopGallery(page);
  const { x, y, width, height } = await alpha.boundingBox();
  // The WebGL thumbnail starts above its HTML slot while the camera settles.
  const target = { x: x + width / 2, y: y + height / 4 };
  await page.mouse.move(target.x, target.y, { steps: 6 });
  await page.waitForFunction(() => document.documentElement.style.cursor === "pointer");
  await page.waitForFunction(() => window.detachedPlayCalls.some(video =>
    video !== window.detachedPlayCalls[0] && !video.paused && video.currentTime > 0));
  await page.mouse.click(target.x, target.y);
  const alphaRoom = page.getByRole("dialog", { name: /^Alpha,/ });
  await alphaRoom.waitFor();
  await page.waitForFunction(() => document.querySelector("dialog video")?.currentTime > 0);
  const previewPlayCount = () => page.evaluate(() => {
    const [hero, ...calls] = window.detachedPlayCalls;
    return calls.filter(media => media !== hero).length;
  });
  const playsBeforeClose = await previewPlayCount();
  await page.mouse.move(3, 4);
  await alphaRoom.getByRole("button", { name: "Close", exact: true }).click();
  await alphaRoom.waitFor({ state: "detached" });
  await page.mouse.move(3, 4);
  await page.waitForFunction(() => window.__getSceneQualityTelemetry().videos.hero?.paused === false);
  assert(await alpha.evaluate(button => document.activeElement === button), "Mouse close restores focus to the gallery trigger.");
  assert.equal(await previewPlayCount(), playsBeforeClose, "Mouse close must not restart the gallery preview with the pointer off the card.");

  await page.keyboard.press("Tab");
  const gamma = page.getByRole("button", { name: /^Open Gamma,/ });
  assert(await gamma.evaluate(button => document.activeElement === button && button.matches(":focus-visible")));
  await page.waitForFunction(previous => {
    const [hero, ...calls] = window.detachedPlayCalls;
    return calls.filter(media => media !== hero).slice(previous).some(media => !media.paused && media.currentTime > 0);
  }, playsBeforeClose);
  await page.mouse.move(target.x, target.y, { steps: 6 });
  await page.waitForFunction(() => document.documentElement.style.cursor === "pointer");
  assert.equal(await gamma.evaluate(button => getComputedStyle(button).outlineStyle), "none",
    "Hovering Alpha must not leave a focus outline on Gamma's transparent HTML slot.");
  await checkFocusEdge(page, gamma);
  await page.keyboard.press("Enter");
  const gammaRoom = page.getByRole("dialog", { name: /^Gamma,/ });
  await gammaRoom.waitFor();
  await page.keyboard.press("Escape");
  await gammaRoom.waitFor({ state: "detached" });
  assert(await gamma.evaluate(button => document.activeElement === button), "Keyboard close restores focus to the gallery trigger.");
  await checkFocusEdge(page, gamma);
}

async function checkMissingGalleryMedia(page) {
  await page.route(/\/(?:posters\/gamma\.jpg|streams\/gamma\/master\.m3u8)(?:\?|$)/, route => route.abort());
  const alpha = await openDesktopGallery(page);
  await page.mouse.move(3, 4);
  await alpha.focus();
  await page.keyboard.press("Tab");
  const gamma = page.getByRole("button", { name: /^Open Gamma,/ });
  await checkFocusEdge(page, gamma);
  const { x, y, width, height } = await gamma.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.waitForFunction(() => document.documentElement.style.cursor === "pointer");
  await page.mouse.down();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.mouse.up();
  await page.getByRole("dialog", { name: /^Gamma,/ }).waitFor();
}

async function holdSceneFont(page) {
  const releaseFont = Promise.withResolvers();
  await page.route("**/fonts/*.TTF", async route => {
    // Hold the 3D text request while allowing the HTML wordmark's CSS font.
    if (route.request().resourceType() !== "font") await releaseFont.promise;
    return route.fallback();
  });
  return releaseFont.resolve;
}

async function checkFocusFallback(page) {
  const releaseFont = await holdSceneFont(page);
  const alpha = page.getByRole("button", { name: /^Open Alpha,/ });
  const gamma = page.getByRole("button", { name: /^Open Gamma,/ });
  const hasNativeFocus = button => button.matches(":focus-visible") && getComputedStyle(button).outlineStyle !== "none";
  try {
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.locator("[data-gallery-plane]").first().waitFor();
    await page.keyboard.press("Tab");
    assert(await alpha.evaluate(hasNativeFocus), "Keyboard focus stays visible while the 3D font loads.");
    await page.keyboard.press("Tab");
    assert(await gamma.evaluate(hasNativeFocus), "The native outline follows Tab before the first frame.");
  } finally {
    releaseFont();
  }
  await page.waitForFunction(() => !!window.__rise);
  await page.mouse.move(3, 4);
  await checkFocusEdge(page, gamma);
  assert.equal(await gamma.evaluate(button => getComputedStyle(button).outlineStyle), "none");
  const contextLoss = await page.locator(".webgl-viewport canvas").evaluateHandle(canvas =>
    canvas.getContext("webgl2").getExtension("WEBGL_lose_context"));
  await contextLoss.evaluate(extension => extension.loseContext());
  await page.waitForFunction(hasNativeFocus, await gamma.elementHandle(), { timeout: 5000 });
  await contextLoss.evaluate(extension => extension.restoreContext());
  await checkFocusEdge(page, gamma);
  assert.equal(await gamma.evaluate(button => getComputedStyle(button).outlineStyle), "none");
}

async function checkHeroOpening(hero) {
  const releaseFont = await holdSceneFont(hero);
  const segment = Promise.withResolvers();
  const firstSegment = /\/streams\/hero\/playback0\.ts$/;
  const fallbackDelay = "60s";
  await hero.route(firstSegment, async route => {
    await segment.promise;
    return route.fallback();
  });
  try {
    await Promise.all([
      hero.waitForRequest(firstSegment),
      hero.goto(base, { waitUntil: "commit" }),
    ]);
    await hero.addStyleTag({ content: `.hero-opening { animation-delay: ${fallbackDelay} !important; }` });
  } finally {
    releaseFont();
  }
  try {
    await hero.waitForFunction(() => !!window.__rise);
    assert(await hero.locator(".hero-opening").evaluate((mask, delay) => {
      const style = getComputedStyle(mask);
      return style.backgroundColor === "rgb(0, 0, 0)" && style.opacity === "1" && style.animationDelay === delay;
    }, fallbackDelay), "The opening stays black until a video frame is available.");
  } finally {
    segment.resolve();
  }
  await hero.waitForFunction(() => window.__getSceneQualityTelemetry?.().videos.hero?.mediaTime > 0);
  await hero.waitForFunction(() => getComputedStyle(document.querySelector(".hero-opening")).opacity === "0",
    null, { timeout: 5000 });
  await waitForRenderedFrame(hero, "After the opening fade", "video");
}

try {
  // Reduced motion removes the canvas, and programmatic scrolling bypasses touch chaining.
  const animated = await context({ ...devices["Pixel 7"], reducedMotion: "no-preference" });
  const hero = await animated.newPage();
  hero.on("pageerror", error => errors.push(error.message));
  await checkHeroOpening(hero);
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
  const thumbnail = firstCard.getByRole("button", { name: /^Play Alpha,/ });
  await thumbnail.tap();
  await firstCard.getByRole("button", { name: "Enter room" }).tap();
  const phoneRoom = hero.getByRole("dialog", { name: /^Alpha,/ });
  await phoneRoom.locator("canvas").waitFor();
  await hero.waitForFunction(() => document.querySelector("dialog video")?.currentTime > 0);
  await hero.waitForFunction(() => window.__getSceneQualityTelemetry().videos.hero?.paused);
  assert.equal(await phoneRoom.getByRole("button", { name: "Explore room" }).count(), 0);
  assert.equal(await phoneRoom.getByRole("slider").count(), 0);
  await phoneRoom.locator("canvas").tap();
  await phoneRoom.getByRole("button", { name: "Play", exact: true }).waitFor();
  assert(await phoneRoom.locator("video").evaluate(video => video.paused));
  await phoneRoom.locator("canvas").tap();
  await phoneRoom.getByRole("button", { name: "Pause", exact: true }).waitFor();
  assert(await phoneRoom.locator("video").evaluate(video => !video.paused));
  const phoneClose = phoneRoom.getByRole("button", { name: "Close" });
  assert((await phoneClose.boundingBox()).x > width / 2, "Close stays on the right without movement instructions.");
  await hero.waitForFunction(() => getComputedStyle(document.querySelector("dialog .room-controls")).opacity === "0");
  await phoneRoom.locator("canvas").tap();
  await phoneRoom.getByRole("button", { name: "Play", exact: true }).waitFor();
  await phoneClose.tap();
  await phoneRoom.waitFor({ state: "detached" });
  await hero.waitForFunction(() => window.__getSceneQualityTelemetry().videos.hero?.paused === false);
  assert(await thumbnail.evaluate(button => document.activeElement === button));
  await animated.close();
  console.log("PASS mobile hero swipe, preview, room playback and return to the thumbnail.");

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
  await direct.goto(`${base}/?video=beta`);
  await direct.getByRole("button", { name: /^Open Alpha,/ }).waitFor();
  assert.equal(await direct.locator("#portfolio-gallery article").count(), 2);
  assert.equal(await direct.getByRole("button", { name: /^Open Beta,/ }).count(), 0);
  assert.equal(await direct.getByRole("dialog").count(), 0);
  await direct.goto(`${base}/?video=alpha`);
  await direct.getByRole("dialog", { name: /^Alpha,/ }).waitFor();
  await direct.waitForFunction(() => document.querySelector("dialog video[controls]")?.currentTime > 0);
  assert.equal(await direct.locator("dialog canvas").count(), 0);
  await direct.keyboard.press("Escape");
  await direct.getByRole("dialog").waitFor({ state: "detached" });
  await direct.getByRole("button", { name: /^Open Alpha,/ }).click();
  await direct.getByRole("dialog", { name: /^Alpha,/ }).waitFor();
  await direct.getByRole("button", { name: "Close", exact: true }).click();
  await direct.getByRole("dialog").waitFor({ state: "detached" });
  await desktop.close();

  const webgl = await context({ viewport: { width: 960, height: 640 }, reducedMotion: "no-preference" });
  const scene = await webgl.newPage();
  scene.on("pageerror", error => errors.push(error.message));
  await scene.goto(`${base}/?video=gamma`);
  const room = scene.getByRole("dialog", { name: /^Gamma,/ });
  const credit = room.getByText("Fixture client", { exact: true });
  await credit.waitFor();
  await scene.waitForFunction(() => document.querySelector("dialog video")?.currentTime > 0);
  assert.equal(await room.getByRole("slider").count(), 0);
  assert.equal(await room.getByRole("button", { name: "Explore room" }).count(), 0);
  const instructions = room.getByText("Mouse to look · WASD to move · Esc to exit", { exact: true });
  const textPosition = element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const { left, top } = range.getBoundingClientRect();
    return { left, top };
  };
  const closeButton = room.getByRole("button", { name: "Close", exact: true });
  const hint = await instructions.evaluate(textPosition);
  const close = await closeButton.evaluate(textPosition);
  const viewport = scene.viewportSize();
  assert(hint.left < viewport.width / 2 && hint.top < viewport.height / 2, "Movement hint is at the top left.");
  assert.equal(hint.left, (await credit.evaluate(textPosition)).left, "Instructions align with the left credit.");
  assert(close.left > viewport.width / 2, "Close stays on the right.");
  assert.equal(hint.top, close.top, "Instructions align with Close.");
  const pauseButton = room.getByRole("button", { name: "Pause", exact: true });
  const playButton = room.getByRole("button", { name: "Play", exact: true });
  await scene.keyboard.press("Tab");
  assert(await closeButton.evaluate(button => button.matches(":focus-visible")));
  await pauseButton.click();
  await playButton.waitFor();
  assert(await scene.evaluate(() => !document.pointerLockElement && document.querySelector("dialog video").paused));
  await playButton.click();
  await pauseButton.waitFor();
  assert(await scene.evaluate(() => !document.pointerLockElement && !document.querySelector("dialog video").paused));
  const waitForOverlay = opacity => scene.waitForFunction(expected => {
    const controls = document.querySelector("dialog .room-controls");
    return controls && getComputedStyle(controls).opacity === expected;
  }, opacity, { timeout: 2000 });
  await waitForOverlay("1");
  await room.locator("canvas").click();
  await scene.waitForFunction(() => document.pointerLockElement === document.querySelector("dialog canvas"));
  assert(await room.locator("video").evaluate(video => !video.paused), "Clicking the screen must not pause playback.");
  await waitForOverlay("0");
  assert.equal(await instructions.count(), 1);
  assert.equal(await credit.count(), 1);
  const buttons = room.locator(".room-controls button");
  assert.equal(await buttons.count(), 2, "Both controls fade with the overlay.");
  assert(await buttons.evaluateAll(elements => elements.every(button => {
    button.focus();
    const { x, y, width, height } = button.getBoundingClientRect();
    return document.activeElement !== button && !button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })), "Hidden controls cannot take focus or receive clicks while walking.");
  await scene.keyboard.press("Escape");
  await scene.waitForFunction(() => !document.pointerLockElement);
  assert(await room.isVisible(), "The first Escape releases the pointer without closing the room.");
  await waitForOverlay("1");
  assert(await instructions.isVisible() && await credit.isVisible());
  assert(await closeButton.isVisible() && await pauseButton.isVisible());
  await scene.keyboard.press("Escape");
  await room.waitFor({ state: "detached" });
  await scene.close();

  const retryScene = await webgl.newPage();
  retryScene.on("pageerror", error => errors.push(error.message));
  await checkRoomPosterOnRetry(retryScene);
  await retryScene.close();
  console.log("PASS rendered WebGL poster before playback and during retry, then rendered video.");

  const gallery = await webgl.newPage();
  gallery.on("pageerror", error => errors.push(error.message));
  await checkFocusFallback(gallery);
  console.log("PASS keyboard focus before the first gallery frame and across WebGL context loss.");
  await checkGalleryFocus(gallery);
  console.log("PASS desktop mouse and keyboard room activation and focus restoration.");
  await checkMissingGalleryMedia(gallery);
  console.log("PASS visible gallery focus and mouse activation without a poster or stream.");
  await webgl.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, [], `Unexpected external requests: ${unexpected.join(", ")}`);
  console.log("PASS mobile intent-only HLS, fixture playback, lazy direct-link room, close and reopen.");
} finally {
  await browser.close();
}
if (process.env.DEX_EVIDENCE_DIR) console.log("DEX_COMPLETE " + JSON.stringify({ id: "burial.public" }));
