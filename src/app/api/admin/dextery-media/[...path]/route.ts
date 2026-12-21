import { createMediaServer } from "@/lib/dextery-media/dextery-server";
import { requirePortfolioAdmin } from "@/lib/supabase/admin";

const base = "/api/admin/dextery-media";
const previewPath = /^\/assets\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/preview$/;
const noStore = { "cache-control": "private, no-store" };

export async function GET(request: Request) {
  const unauthorized = await requirePortfolioAdmin(request);
  if (unauthorized) {
    unauthorized.headers.set("cache-control", noStore["cache-control"]);
    return unauthorized;
  }

  const path = new URL(request.url).pathname.slice(base.length);
  if (process.env.DEXTERY_MEDIA_ENABLED !== "true" || (path !== "/assets" && !previewPath.test(path))) {
    return Response.json({ error: "Media endpoint not found." }, { status: 404, headers: noStore });
  }

  try {
    const server = createMediaServer({
      origin: process.env.DEXTERY_MEDIA_ORIGIN ?? "",
      token: process.env.DEXTERY_MEDIA_TOKEN ?? "",
    });
    return await server.proxy(request, base);
  } catch {
    return Response.json({ error: "Shared media is temporarily unavailable." }, { status: 503, headers: noStore });
  }
}
