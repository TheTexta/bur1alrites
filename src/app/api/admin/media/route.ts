import { NextResponse } from "next/server";
import { inspectMedia, removeUnusedMedia } from "@/lib/media-library-server";
import { requirePortfolioAdmin } from "@/lib/supabase/admin";

function failed(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request) {
  const unauthorized = await requirePortfolioAdmin(request);
  if (unauthorized) return unauthorized;
  try {
    return NextResponse.json(await inspectMedia(), { headers: { "cache-control": "no-store" } });
  } catch {
    return failed("Could not verify the complete media inventory. No files can be removed. Refresh Media or ask the operator to inspect configuration.", 503);
  }
}

export async function DELETE(request: Request) {
  try {
    if (new URL(request.headers.get("origin") ?? "").origin !== new URL(request.url).origin) return failed("Invalid request origin.", 403);
  } catch { return failed("Invalid request origin.", 403); }
  const unauthorized = await requirePortfolioAdmin(request);
  if (unauthorized) return unauthorized;
  try {
    return NextResponse.json(await removeUnusedMedia(await request.json()), { headers: { "cache-control": "no-store" } });
  } catch {
    // A lost R2 response is not a safe retry. Do not return signed tokens/SDK errors.
    return failed("Removal was refused or its outcome could not be verified. Refresh Media before trying again; registered or uncertain files are protected.", 409);
  }
}
