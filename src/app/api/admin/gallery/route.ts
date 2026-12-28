import { NextResponse } from "next/server";

import { getGalleryItemById, listGalleryItems } from "@/lib/gallery";
import { requirePortfolioAdmin } from "@/lib/supabase/admin";

export async function GET(request: Request) {
  const unauthorized = await requirePortfolioAdmin(request);
  if (unauthorized) return unauthorized;

  const ids = new URL(request.url).searchParams.getAll("id");
  try {
    if (ids.length) {
      const id = Number(ids[0]);
      if (ids.length !== 1 || !/^[0-9]+$/.test(ids[0]) || !Number.isSafeInteger(id) || id <= 0) {
        return NextResponse.json({ error: "Invalid gallery item ID." }, { status: 400 });
      }
      return NextResponse.json({ item: await getGalleryItemById(id) }, { headers: { "cache-control": "no-store" } });
    }

    const items = await listGalleryItems();
    if (items) return NextResponse.json({ items });
  } catch {
    return NextResponse.json({ error: "Could not load the gallery. Select Refresh gallery to try again." }, { status: 503 });
  }
  return NextResponse.json({ error: "The gallery is unavailable. Ask a site administrator to check its setup." }, { status: 503 });
}
