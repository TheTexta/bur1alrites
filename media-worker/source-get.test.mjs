import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@aws-sdk/client-s3", async importOriginal => ({
  ...await importOriginal(),
  S3Client: class { send(command) { return mock.send(command); } },
}));
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getObject } from "./r2.mjs";

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_S3_API_ENDPOINT", "https://r2.invalid");
  vi.stubEnv("CLOUDFLARE_ACCESS_ID", "fictional-access");
  vi.stubEnv("CLOUDFLARE_SECRET_KEY", "fictional-secret");
  vi.stubEnv("CLOUDFLARE_R2_BUCKET", "fictional-bucket");
  mock.send.mockReset().mockResolvedValue({ Body: "fictional response" });
});
afterEach(() => { vi.unstubAllEnvs(); });

it("forwards a job download's IfMatch to the actual SDK command without making requests", async () => {
  await getObject("source.mov", { IfMatch: '"original"' });
  expect(mock.send.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
  expect(mock.send.mock.calls[0][0].input).toEqual({
    Bucket: "fictional-bucket", Key: "source.mov", IfMatch: '"original"',
  });
});

it("leaves scanner/manifest/migration GET requests unconditional", async () => {
  await getObject("legacy.mov");
  expect(mock.send.mock.calls[0][0].input).toEqual({ Bucket: "fictional-bucket", Key: "legacy.mov" });
});
