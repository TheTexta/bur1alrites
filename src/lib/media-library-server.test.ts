import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mediaConfirmation } from "./media-library";

const mock = vi.hoisted(() => ({ head: vi.fn(), list: vi.fn(), send: vi.fn(), fetch: vi.fn(), client: vi.fn(), destroy: vi.fn() }));
vi.mock("@aws-sdk/client-s3", async importOriginal => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    S3Client: vi.fn().mockImplementation(function (config: unknown) {
      mock.client(config);
      return { send: mock.send, destroy: mock.destroy };
    }),
  };
});
vi.mock("../../media-worker/r2.mjs", () => ({
  r2Configuration: () => ({ secretAccessKey: "fixture-secret", bucket: "fixture-bucket", endpoint: process.env.CLOUDFLARE_S3_API_ENDPOINT }), r2Bucket: () => "fixture-bucket",
  r2Client: () => ({ send: mock.send }), headObject: mock.head, listObjects: mock.list,
}));
import { inspectMedia, removeUnusedMedia } from "./media-library-server";

const session = "532ac2d1-854d-42f8-a557-95541b410e33";
const key = `portfolio-images/incoming/${session}.mov`;
const original = "portfolio-images/unused.mov";
const modified = new Date("2026-12-09T00:00:00Z");
const incoming = { Key: key, Size: 123, LastModified: modified, ETag: '"fixture-etag"' };
const info = () => ({
  ContentLength: 123, LastModified: modified, ETag: '"fixture-etag"', ContentType: "video/quicktime",
  Metadata: { "upload-session-id": session, "destination-key": original },
});
const row = (status = "published", slug = "registered") => ({
  slug, extension: "mov", width: 320, height: 180, title: "Registered clip", client: "Fixture",
  type: "Clip", year: "2026", status, sort_order: 0, processing_error: null, upload_session_id: null,
});
function gallery(rows: unknown[], total = rows.length) {
  return Response.json(rows, { headers: { "content-range": `${rows.length ? `0-${rows.length - 1}` : "*"}/${total}` } });
}
async function reviewed() {
  const entry = (await inspectMedia()).entries.find(entry => entry.status === "eligible")!;
  return { id: entry.id, token: entry.deleteToken, confirmation: mediaConfirmation(entry) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-12T00:00:00Z"));
  vi.stubGlobal("fetch", mock.fetch);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:43199");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-service-key");
  vi.stubEnv("NEXT_PUBLIC_CLOUDFLARE_R2_MEDIA_URL", "https://media.invalid/bur1alrites");
  vi.stubEnv("NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL", "https://images.invalid/bur1alrites");
  vi.stubEnv("CMS_MEDIA_DELETE_ENABLED", "true");
  vi.stubEnv("CLOUDFLARE_S3_API_ENDPOINT", "https://first.invalid");
  vi.stubEnv("NEXT_PUBLIC_PORTFOLIO_IMAGE_BASE_PATH", "portfolio-images");
  vi.clearAllMocks();
  mock.fetch.mockImplementation(async () => gallery([]));
  mock.list.mockResolvedValue([incoming]);
  mock.head.mockResolvedValue(info());
  mock.send.mockResolvedValue({});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("editor-owned media inventory", () => {
  it("inspects only the configured storage prefix, never bundled assets or embeds", async () => {
    const result = await inspectMedia();
    expect(mock.list).toHaveBeenCalledExactlyOnceWith("portfolio-images/");
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      status: "eligible", slug: "unused", originalUrl: null, posterUrl: null,
      files: [{ key, size: 123, contentType: "video/quicktime", etag: '"fixture-etag"' }],
    });
    expect(result.entries[0].deleteToken).toBeTruthy();
  });
  it.each(["published", "archived", "processing", "failed"])("protects every %s registered original, poster and stream", async status => {
    mock.fetch.mockImplementation(async () => gallery([row(status)]));
    mock.list.mockResolvedValue([
      { ...incoming, Key: "portfolio-images/registered.mov" },
      { ...incoming, Key: "portfolio-images/posters/registered.jpg" },
      { ...incoming, Key: "portfolio-images/streams/registered/master.m3u8" },
      { ...incoming, Key: "portfolio-images/streams/registered/v1/segment-001.m4s" },
    ]);
    const result = await inspectMedia();
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      status: "registered", galleryStatus: status, dimensions: "320 × 180",
      originalUrl: "https://media.invalid/bur1alrites/portfolio-images/registered.mov",
      posterUrl: "https://images.invalid/bur1alrites/portfolio-images/posters/registered.jpg",
      streamUrl: "https://media.invalid/bur1alrites/portfolio-images/streams/registered/master.m3u8",
    });
    expect(result.entries[0].files).toHaveLength(4);
    expect(result.entries[0].deleteToken).toBeUndefined();
    if (status === "archived") expect(result.entries[0].reason).toContain("Media file URLs stay public");
  });
  it("protects registered clips even when storage is missing", async () => {
    mock.fetch.mockImplementation(async () => gallery([row()]));
    mock.list.mockResolvedValue([]);
    const { entries } = await inspectMedia();
    expect(entries[0]).toMatchObject({ status: "registered", files: [] });
  });
  it.each([
    { LastModified: new Date("2026-12-11T23:00:00Z") },
    { ETag: '"changed"' }, { ContentLength: 124 }, { ContentType: "application/octet-stream" },
    { Metadata: {} },
    { Metadata: { "upload-session-id": session, "destination-key": "portfolio-images/../escape.mov" } },
    { Metadata: { "upload-session-id": "other", "destination-key": original } },
  ])("blocks active, changed and unverifiable incoming objects: %j", async change => {
    mock.head.mockResolvedValue({ ...info(), ...change });
    const { entries } = await inspectMedia();
    expect(entries[0].status).toBe("blocked");
    expect(entries[0].deleteToken).toBeUndefined();
  });
  it.each([
    "portfolio-images/unused.mov", "portfolio-images/unused.mp4",
    "portfolio-images/posters/unused.jpg", "portfolio-images/streams/unused/v1/segment.m4s",
  ])("protects incoming recovery when related final media exists: %s", async Key => {
    mock.list.mockResolvedValue([incoming, { ...incoming, Key }]);
    const { entries } = await inspectMedia();
    expect(entries.find(entry => entry.id === `object:${key}`)?.status).toBe("blocked");
    expect(entries.every(entry => !entry.deleteToken)).toBe(true);
  });
  it.each(["destination", "session"])("protects incoming reservations/jobs by %s", async mode => {
    mock.fetch.mockImplementation(async () => gallery([{ ...row("processing", mode === "destination" ? "unused" : "another"), upload_session_id: mode === "session" ? session : null }]));
    const { entries } = await inspectMedia();
    expect(entries.find(entry => entry.id === `object:${key}`)?.status).toBe("blocked");
  });
  it("does not equate a finalized orphan or unknown storage object with unused", async () => {
    mock.list.mockResolvedValue([{ ...incoming, Key: original }, { ...incoming, Key: "portfolio-images/unknown.bin" }]);
    expect((await inspectMedia()).entries.every(entry => entry.status === "blocked" && !entry.deleteToken)).toBe(true);
  });
  it("paginates gallery references despite a server-imposed row cap", async () => {
    mock.fetch.mockImplementation(async (url: string) =>
      url.endsWith("offset=0") ? gallery([row()], 2) : gallery([row("archived", "unused")], 2));
    expect((await inspectMedia()).entries.find(entry => entry.id === `object:${key}`)?.status).toBe("blocked");
    expect(mock.fetch).toHaveBeenCalledTimes(2);
    expect(mock.fetch.mock.calls[0][1].cache).toBe("no-store");
  });
  it("uses an exact identity lookup to protect references that changed between pages", async () => {
    mock.fetch.mockImplementation(async (url: string) => url.includes("or=(") ? gallery([{ id: 7 }]) : gallery([]));
    expect((await inspectMedia()).entries[0].status).toBe("blocked");
    expect(mock.fetch.mock.calls[1][0]).toContain(`or=(slug.eq.unused,upload_session_id.eq.${session})`);
    expect(mock.send).not.toHaveBeenCalled();
  });
  it("fails closed if the exact reference lookup is unavailable", async () => {
    mock.fetch.mockImplementation(async (url: string) => url.includes("or=(") ? Response.json({ error: "Unavailable" }, { status: 503 }) : gallery([]));
    await expect(inspectMedia()).rejects.toThrow("references");
    expect(mock.send).not.toHaveBeenCalled();
  });
  it.each(["missing-count", "empty-page", "malformed-row", "changed-count", "http-error"])("fails closed on incomplete gallery evidence: %s", async failure => {
    mock.fetch.mockImplementation(async (_url: string) => {
      if (failure === "missing-count") return Response.json([]);
      if (failure === "empty-page") return gallery([], 1);
      if (failure === "malformed-row") return gallery([{ slug: "unsafe/slug" }]);
      if (failure === "http-error") return Response.json({ error: "fixture" }, { status: 503 });
      return _url.endsWith("offset=0") ? gallery([row()], 2) : gallery([row("failed", "another")], 3);
    });
    await expect(inspectMedia()).rejects.toThrow();
    expect(mock.send).not.toHaveBeenCalled();
  });
});

describe("reviewed permanent removal", () => {
  it("is disabled by default, without creating deletion tokens", async () => {
    vi.stubEnv("CMS_MEDIA_DELETE_ENABLED", "");
    const result = await inspectMedia();
    expect(result.deletionEnabled).toBe(false);
    expect(result.entries[0].deleteToken).toBeUndefined();
    await expect(removeUnusedMedia({})).rejects.toThrow("disabled");
    expect(mock.send).not.toHaveBeenCalled();
  });
  it("requires a signed review and exact confirmation; never accepts client paths", async () => {
    const body = await reviewed();
    await expect(removeUnusedMedia({ ...body, token: "tampered" })).rejects.toThrow();
    await expect(removeUnusedMedia({ ...body, id: `object:${original}` })).rejects.toThrow();
    await expect(removeUnusedMedia({ ...body, confirmation: "yes", key: original })).rejects.toThrow("exact");
    expect(mock.send).not.toHaveBeenCalled();
  });
  it("expires the review after ten minutes", async () => {
    const body = await reviewed();
    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    await expect(removeUnusedMedia(body)).rejects.toThrow("expired");
    expect(mock.send).not.toHaveBeenCalled();
  });
  it("rechecks all references and blocks newly registered/active jobs", async () => {
    const body = await reviewed();
    mock.fetch.mockImplementation(async () => gallery([row("processing", "unused")]));
    await expect(removeUnusedMedia(body)).rejects.toThrow("eligible");
    expect(mock.send).not.toHaveBeenCalled();
  });
  it("rechecks object identity and binds the destination as well as bytes", async () => {
    const body = await reviewed();
    mock.head.mockResolvedValue({ ...info(), Metadata: { "upload-session-id": session, "destination-key": "portfolio-images/different.mov" } });
    await expect(removeUnusedMedia(body)).rejects.toThrow("changed");
    expect(mock.send).not.toHaveBeenCalled();
  });
  it("uses one conditional deletion for the reviewed expired incoming original and verifies absence", async () => {
    const body = await reviewed();
    mock.send.mockResolvedValueOnce({}).mockRejectedValueOnce({ name: "NotFound", $metadata: { httpStatusCode: 404 } });
    expect(await removeUnusedMedia(body)).toEqual({ removed: true });
    const command = mock.send.mock.calls[0][0];
    expect(command.constructor.name).toBe("DeleteObjectCommand");
    expect(command.input).toEqual({ Bucket: "fixture-bucket", Key: key, IfMatch: '"fixture-etag"' });
    expect(mock.send).toHaveBeenCalledTimes(2);
    expect(mock.send.mock.calls[1][0].constructor.name).toBe("HeadObjectCommand");
    expect(mock.send.mock.calls[1][0].input).toEqual({ Bucket: "fixture-bucket", Key: key });
    expect(mock.client).toHaveBeenCalledWith(expect.objectContaining({ maxAttempts: 1 }));
    expect(mock.destroy).toHaveBeenCalledOnce();
  });
  it("rejects a different account even when the bucket and object identity match", async () => {
    const body = await reviewed();
    vi.stubEnv("CLOUDFLARE_S3_API_ENDPOINT", "https://second.invalid");
    await expect(removeUnusedMedia(body)).rejects.toThrow("changed");
    expect(mock.send).not.toHaveBeenCalled();
  });
  it("does not accept a missing bucket as object absence", async () => {
    const body = await reviewed();
    mock.send.mockResolvedValueOnce({}).mockRejectedValueOnce({ name: "NoSuchBucket", $metadata: { httpStatusCode: 404 } });
    await expect(removeUnusedMedia(body)).rejects.toMatchObject({ name: "NoSuchBucket" });
    expect(mock.send).toHaveBeenCalledTimes(2);
  });
  it("never automatically retries a lost deletion response", async () => {
    const body = await reviewed();
    mock.send.mockRejectedValue(new Error("Fixture lost response"));
    await expect(removeUnusedMedia(body)).rejects.toThrow("lost response");
    expect(mock.send).toHaveBeenCalledTimes(1);
    expect(mock.client).toHaveBeenCalledWith(expect.objectContaining({ maxAttempts: 1 }));
    expect(mock.destroy).toHaveBeenCalledOnce();
  });
  it("reports uncertainty when absence cannot be verified", async () => {
    const body = await reviewed();
    await expect(removeUnusedMedia(body)).rejects.toThrow("verify removal");
    expect(mock.send).toHaveBeenCalledTimes(2);
  });
});
