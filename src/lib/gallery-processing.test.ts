import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./supabase/config", () => ({ getSupabaseUrl: () => "https://database.invalid" }));
import { enqueueGalleryProcessing } from "./gallery";

const sessionId = "532ac2d1-854d-42f8-a557-95541b410e33";
const request = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", request);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fictional-service-key");
  vi.stubEnv("HLS_JOBS_ENABLED", "");
  request.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("service-only processing enqueue rollout", () => {
  it.each(["", "false", "1", "TRUE"])("does not call a new RPC with mode %s", async mode => {
    vi.stubEnv("HLS_JOBS_ENABLED", mode);
    await enqueueGalleryProcessing(sessionId);
    expect(request).not.toHaveBeenCalled();
  });
  it("enqueues the stable upload identity using the existing service-role adapter", async () => {
    vi.stubEnv("HLS_JOBS_ENABLED", "true");
    await enqueueGalleryProcessing(sessionId);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "https://database.invalid/rest/v1/rpc/enqueue_gallery_processing",
      expect.objectContaining({
        method: "POST", body: JSON.stringify({ session_id: sessionId }),
        headers: expect.objectContaining({ Authorization: "Bearer fictional-service-key" }),
      }),
    );
  });
  it("does not acknowledge a missing or failed enqueue", async () => {
    vi.stubEnv("HLS_JOBS_ENABLED", "true");
    request.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(enqueueGalleryProcessing(sessionId)).rejects.toMatchObject({ status: 404 });
  });
});
