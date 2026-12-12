import { describe, expect, it, vi } from "vitest";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createJobRunner } from "./jobs.mjs";
import { createSourceDownloader, createSourceProcessor } from "./process-source.mjs";
import { createWorkerMonitor } from "./monitor.mjs";

const job = {
  gallery_id: 42, slug: "private-clip", extension: "mov", status: "processing",
  upload_session_id: "532ac2d1-854d-42f8-a557-95541b410e33",
  lease_token: "14cb5ef5-c85e-4722-af32-467be1193778",
};
const metadata = {
  ContentLength: 8, ContentType: "video/quicktime", ETag: '"original"',
  LastModified: new Date("2026-12-12T00:00:00Z"),
  Metadata: { "upload-session-id": job.upload_session_id, "hls-source-version": "original-version" },
};
const master = "portfolio-images/streams/private-clip/master.m3u8";

function fixture({ entry = metadata, current = null, object = metadata } = {}) {
  const files = new Map();
  let body;
  // In-memory R2 semantics, real Node streams: a missing object rejects GET and
  // replacement bytes fail the server-side If-Match condition before streaming.
  const getObject = vi.fn(async (_key, options) => {
    if (!object) throw Object.assign(new Error("NoSuchKey"), { $metadata: { httpStatusCode: 404 } });
    if (options?.IfMatch && object.ETag !== options.IfMatch) {
      throw Object.assign(new Error("PreconditionFailed"), { $metadata: { httpStatusCode: 412 } });
    }
    body = Readable.from([Buffer.from("orig"), Buffer.from("inal")]);
    return { ...object, Body: body };
  });
  const createWriteStream = vi.fn(path => new Writable({
    write(chunk, _encoding, done) {
      files.set(path, Buffer.concat([files.get(path) ?? Buffer.alloc(0), chunk]));
      done();
    },
  }));
  const effects = {
    headObject: vi.fn().mockResolvedValueOnce(metadata).mockResolvedValue(entry),
    readObjectIfPresent: vi.fn(async () => current),
    downloadObject: vi.fn(createSourceDownloader({ getObject, createWriteStream, pipeline })),
    uploadObject: vi.fn(async () => {}),
    updateCatalogStatus: vi.fn(async () => {}),
    inspectVideo: vi.fn(async () => ({ width: 320, height: 240, frameRate: 24 })),
    encodeVariant: vi.fn(async (sourcePath, directory) => {
      files.set(`${directory}/index.m3u8`, Buffer.from(`encoded ${files.get(sourcePath)}`));
    }),
    createPoster: vi.fn(async (_source, path) => { files.set(path, Buffer.from("poster")); }),
    statfs: vi.fn(async () => ({ bavail: 10 * 1024 ** 3, bsize: 1 })),
    tmpdir: () => "/fake-scratch",
    mkdtemp: vi.fn(async () => "/fake-scratch/work"),
    mkdir: vi.fn(async () => {}),
    listFiles: vi.fn(async () => [...files.keys()]),
    readFile: vi.fn(async path => files.get(path)),
    rm: vi.fn(async () => {}),
    log: vi.fn(),
  };
  const client = { claim: vi.fn(async () => job), renew: vi.fn(async () => true), finish: vi.fn(async () => true) };
  const monitor = createWorkerMonitor({ sampleScratch: async () => 1, emit: vi.fn() });
  const run = () => createJobRunner({
    client, headObject: effects.headObject,
    processSource: createSourceProcessor(effects),
    updateCatalogStatus: effects.updateCatalogStatus, monitor, logFailure: vi.fn(),
  })();
  return { effects, client, monitor, files, run, getObject, createWriteStream, body: () => body };
}

describe("job runner with the real source processor", () => {
  it.each([
    ["missing", null],
    ["session", { ...metadata, Metadata: { ...metadata.Metadata, "upload-session-id": "another-upload" } }],
    ["etag", { ...metadata, ETag: '"replacement"' }],
    ["size", { ...metadata, ContentLength: 9 }],
    ["type", { ...metadata, ContentType: "video/mp4" }],
    ["modified", { ...metadata, LastModified: new Date("2026-12-12T00:00:01Z") }],
    ["fingerprint", { ...metadata, Metadata: { ...metadata.Metadata, "hls-source-version": "replacement-version" } }],
  ])("never completes/reuses a job when the source is %s at processor entry", async (_kind, entry) => {
    const f = fixture({ entry, current: Buffer.from("#EXTM3U\noriginal-version/source/index.m3u8\n") });
    await f.run();
    expect(f.effects.headObject).toHaveBeenCalledTimes(2);
    expect(f.client.finish).toHaveBeenCalledExactlyOnceWith(job, false);
    expect(f.effects.updateCatalogStatus).toHaveBeenLastCalledWith(job.slug, "failed", expect.any(String));
    for (const effect of ["readObjectIfPresent", "downloadObject", "inspectVideo", "encodeVariant", "uploadObject", "mkdtemp"]) {
      expect(f.effects[effect]).not.toHaveBeenCalled();
    }
    expect(f.monitor.snapshot()).toMatchObject({ source_failures_total: 1, sources_checked_total: 1 });
  });

  it("still reuses a matching source fingerprint without downloading, encoding or uploading", async () => {
    const f = fixture({ current: Buffer.from("#EXTM3U\noriginal-version/source/index.m3u8\n") });
    await f.run();
    expect(f.client.finish).toHaveBeenCalledExactlyOnceWith(job, true);
    expect(f.effects.updateCatalogStatus).toHaveBeenCalledExactlyOnceWith(job.slug, "published");
    expect(f.effects.downloadObject).not.toHaveBeenCalled();
    expect(f.effects.uploadObject).not.toHaveBeenCalled();
  });

  it("still publishes a matching job's immutable output before poster/master and completion", async () => {
    const f = fixture();
    await f.run();
    expect(f.client.finish).toHaveBeenCalledExactlyOnceWith(job, true);
    expect(f.effects.uploadObject.mock.calls.map(([key]) => key)).toEqual([
      "portfolio-images/streams/private-clip/original-version/source/index.m3u8",
      "portfolio-images/posters/private-clip.jpg", master,
    ]);
    expect(f.effects.uploadObject.mock.invocationCallOrder.at(-1)).toBeLessThan(f.client.finish.mock.invocationCallOrder[0]);
    expect(f.getObject).toHaveBeenCalledExactlyOnceWith("portfolio-images/private-clip.mov", { IfMatch: metadata.ETag });
    expect(f.effects.uploadObject.mock.calls[0][1].toString()).toBe("encoded original");
    expect(f.effects.rm).toHaveBeenCalledOnce();
  });

  it.each([
    ["deleted", null],
    ["replaced bytes", { ...metadata, ETag: '"replacement"' }],
    ["session", { ...metadata, Metadata: { ...metadata.Metadata, "upload-session-id": "another-upload" } }],
    ["size", { ...metadata, ContentLength: 9 }],
    ["type", { ...metadata, ContentType: "video/mp4" }],
    ["modified", { ...metadata, LastModified: new Date("2026-12-12T00:00:01Z") }],
    ["fingerprint", { ...metadata, Metadata: { ...metadata.Metadata, "hls-source-version": "replacement-version" } }],
  ])("fails retryably without encoding/publishing when GET sees %s after both HEADs matched", async (_kind, object) => {
    const f = fixture({ object });
    await f.run();
    expect(f.effects.headObject).toHaveBeenCalledTimes(2);
    expect(f.getObject).toHaveBeenCalledExactlyOnceWith("portfolio-images/private-clip.mov", { IfMatch: metadata.ETag });
    expect(f.client.finish).toHaveBeenCalledExactlyOnceWith(job, false);
    expect(f.effects.updateCatalogStatus).toHaveBeenLastCalledWith(job.slug, "failed", expect.any(String));
    expect(f.createWriteStream).not.toHaveBeenCalled();
    expect(f.effects.inspectVideo).not.toHaveBeenCalled();
    expect(f.effects.encodeVariant).not.toHaveBeenCalled();
    expect(f.effects.uploadObject).not.toHaveBeenCalled();
    expect(f.effects.rm).toHaveBeenCalledExactlyOnceWith("/fake-scratch/work", { force: true, recursive: true });
    if (f.body()) expect(f.body().destroyed).toBe(true);
  });

  it("refuses an unpinnable job snapshot instead of silently making an unconditional GET", async () => {
    const getObject = vi.fn();
    const download = createSourceDownloader({ getObject, createWriteStream: vi.fn(), pipeline });
    await expect(download("source.mov", "/fake-scratch/source.mov", { ...metadata, ETag: undefined }))
      .rejects.toThrow("snapshot is invalid");
    expect(getObject).not.toHaveBeenCalled();
  });

  it("preserves unconditional scanner downloads and the scanner's disappeared-source skip", async () => {
    const f = fixture();
    await f.effects.downloadObject("legacy.mov", "/fake-scratch/legacy.mov");
    expect(f.getObject).toHaveBeenCalledExactlyOnceWith("legacy.mov");
    expect(f.files.get("/fake-scratch/legacy.mov").toString()).toBe("original");
    f.effects.headObject.mockReset().mockResolvedValue(null);
    await createSourceProcessor(f.effects)({ Key: "legacy.mov", name: "legacy.mov" });
    expect(f.effects.updateCatalogStatus).not.toHaveBeenCalled();
    expect(f.effects.uploadObject).not.toHaveBeenCalled();
  });
});
