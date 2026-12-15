import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { basename, join } from "node:path";

export async function createBrowserArtifacts(suite) {
  const outputRoot = process.env.CMS_BROWSER_ARTIFACTS || tmpdir();
  await mkdir(outputRoot, { recursive: true });
  return mkdtemp(join(outputRoot, `bur1alrites-${suite}-`));
}

export function onBrowserInterrupt(cancel) {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"].filter(signal => signal in constants.signals);
  const interrupt = signal => {
    process.exitCode = 128 + constants.signals[signal];
    cancel(signal);
  };
  for (const signal of signals) process.on(signal, interrupt);
  return () => {
    for (const signal of signals) process.off(signal, interrupt);
  };
}

export async function withMediaFixtures(runWithFixtures) {
  let scratch;
  let encoder;
  const stopListening = onBrowserInterrupt(() => encoder?.kill("SIGKILL"));
  try {
    scratch = await mkdtemp(join(tmpdir(), "bur1alrites-cms-media-"));
    const source = join(scratch, "fixture.mp4");
    const encodes = [
      ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", source],
      ["-i", source, "-c", "copy", "-hls_time", "1", "-hls_playlist_type", "vod", join(scratch, "playback.m3u8")],
      ["-i", source, "-frames:v", "1", join(scratch, "poster.jpg")],
    ];
    for (const args of encodes) {
      if (process.exitCode) return;
      encoder = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
      const [code] = await once(encoder, "close");
      encoder = undefined;
      if (process.exitCode) return;
      assert.equal(code, 0, `FFmpeg failed to generate ${basename(args.at(-1))}`);
    }
    return await runWithFixtures(scratch);
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
    stopListening();
  }
}
