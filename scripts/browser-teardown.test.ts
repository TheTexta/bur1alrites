import { writeFile } from "node:fs/promises";
import { createServer, Server } from "node:http";
import { chromium, type Browser } from "playwright";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  writeFile: vi.fn(),
}));
vi.mock("node:http", async importOriginal => {
  const http = await importOriginal<typeof import("node:http")>();
  return { ...http, createServer: vi.fn(http.createServer) };
});
vi.mock("playwright", () => ({ chromium: { launch: vi.fn() } }));
vi.mock("./lib/cms-browser-fixtures.mjs", () => ({
  createBrowserArtifacts: async () => "fixture-artifacts",
  onBrowserInterrupt: vi.fn(),
  withMediaFixtures: vi.fn(),
}));
vi.mock("./lib/offline-environment.mjs", () => ({
  nextBinary: "fixture-next",
  offlineEnvironment: () => ({}),
}));

afterEach(() => vi.unstubAllEnvs());

it("closes the fixture server when reserving the Next port fails", async () => {
  const fixture = new Server();
  const reservation = new Server();
  const failure = new Error("Port reservation failed");
  vi.spyOn(reservation, "listen").mockImplementation(() => {
    expect(fixture.listening).toBe(true);
    queueMicrotask(() => reservation.emit("error", failure));
    return reservation;
  });
  vi.mocked(createServer).mockReturnValueOnce(fixture).mockReturnValueOnce(reservation);

  try {
    await expect(import("./test-e2e.mjs")).rejects.toBe(failure);
    expect(fixture.listening).toBe(false);
  } finally {
    if (fixture.listening) await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});

it("closes Chromium when the adoption report cannot be written", async () => {
  vi.stubEnv("CMS_TEST_BASE_URL", "http://127.0.0.1:4313");
  vi.stubEnv("CMS_BROWSER_RUN_ARTIFACTS", "fixture-artifacts");
  vi.stubEnv("CMS_BROWSER_MEDIA_FIXTURES", "fixture-media");
  const failure = new Error("Cannot write adoption results");
  const browser = {
    newContext: vi.fn().mockRejectedValue(new Error("Stop before running browser cases")),
    close: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(chromium.launch).mockResolvedValue(browser as unknown as Browser);
  vi.mocked(writeFile).mockRejectedValue(failure);

  await expect(import("./test-cms-adoption-browser.mjs")).rejects.toBe(failure);
  expect(browser.close).toHaveBeenCalledOnce();
});
