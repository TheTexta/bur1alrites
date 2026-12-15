import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe.skipIf(process.platform === "win32")("CMS browser fixture cleanup", () => {
  let root: string;
  let artifacts: string;
  let scratch: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "cms-browser-fixtures-test-"));
    artifacts = join(root, "artifacts");
    scratch = join(root, "scratch");
    await Promise.all([mkdir(artifacts), mkdir(scratch)]);
    await writeFile(join(root, "ffmpeg"), `#!/usr/bin/env node
const fs = require("node:fs");
const output = process.argv.at(-1);
const marker = process.env.FFMPEG_MARKER;
fs.writeFileSync(output, "partial fixture");
fs.writeFileSync(marker + ".tmp", output);
fs.renameSync(marker + ".tmp", marker);
if (process.env.FFMPEG_WAIT) setTimeout(() => process.exit(23), 5000);
else process.exit(23);
`, { mode: 0o700 });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function run(label: string, wait = false) {
    const marker = join(root, label);
    const child = spawn(process.execPath, ["scripts/test-cms-browser.mjs"], {
      env: {
        NODE_ENV: "test",
        PATH: `${root}${delimiter}${process.env.PATH}`,
        TMPDIR: scratch,
        CMS_BROWSER_ARTIFACTS: artifacts,
        FFMPEG_MARKER: marker,
        FFMPEG_WAIT: wait ? "1" : "",
      },
      stdio: "ignore",
    });
    return {
      child,
      exit: once(child, "exit"),
      output: () => vi.waitFor(() => readFile(marker, "utf8"), { timeout: 2_000 }),
    };
  }

  it("removes a partial encode and preserves caller-owned files", async () => {
    const existing = join(artifacts, "fixture.mp4");
    await writeFile(existing, "keep me");
    const runWithError = run("failed");

    expect((await runWithError.exit)[0]).toBe(1);
    expect(await readFile(existing, "utf8")).toBe("keep me");
    await expect(readFile(await runWithError.output())).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(scratch)).toEqual([]);
  });

  it.each([["SIGTERM", 143], ["SIGHUP", 129]] as const)("isolates runs and cleans up after %s", async (signal, exitCode) => {
    const existing = join(artifacts, "gallery-desktop-light.png");
    await writeFile(existing, "prior screenshot");
    const first = run("first", true);
    const second = run("second", true);
    try {
      const [firstOutput, secondOutput] = await Promise.all([first.output(), second.output()]);
      expect(dirname(firstOutput)).not.toBe(dirname(secondOutput));

      first.child.kill("SIGINT");
      expect((await first.exit)[0]).toBe(130);
      await expect(readFile(firstOutput)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(secondOutput, "utf8")).toBe("partial fixture");

      second.child.kill(signal);
      expect((await second.exit)[0]).toBe(exitCode);
      expect(await readdir(scratch)).toEqual([]);
      expect(await readFile(existing, "utf8")).toBe("prior screenshot");
      const runDirectories = (await readdir(artifacts, { withFileTypes: true }))
        .filter(entry => entry.isDirectory() && entry.name.startsWith("bur1alrites-cms-"));
      expect(runDirectories).toHaveLength(2);
    } finally {
      first.child.kill("SIGTERM");
      second.child.kill("SIGTERM");
      await Promise.all([first.exit, second.exit]);
    }
  });
});
