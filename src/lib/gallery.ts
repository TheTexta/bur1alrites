import { getSupabaseUrl } from "./supabase/config";

export type GalleryStatus = "processing" | "published" | "failed" | "archived";

export type GalleryItem = {
  slug: string;
  extension: string;
  width: number;
  height: number;
  title: string;
  client: string;
  type: string;
  year: string;
  status?: GalleryStatus;
  sort_order?: number;
};

export type AdminGalleryItem = GalleryItem & {
  id: number;
  updated_at: string;
  status: GalleryStatus;
  sort_order: number;
  processing_error: string | null;
};

type GalleryRow = AdminGalleryItem & { created_at: string; upload_session_id?: string | null };

const ADMIN_GALLERY_COLUMNS = "id,slug,extension,width,height,title,client,type,year,status,sort_order,processing_error,created_at,updated_at";

export class GalleryRequestError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

function serviceRoleKey() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Missing required Supabase env var: SUPABASE_SERVICE_ROLE_KEY");
  return key;
}

async function galleryRequest(path: string, init?: RequestInit) {
  return fetch(`${getSupabaseUrl()}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceRoleKey(),
      Authorization: `Bearer ${serviceRoleKey()}`,
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });
}

export async function listPublicGalleryItems(): Promise<GalleryItem[]> {
  const response = await galleryRequest(
    "gallery_items?select=slug,extension,width,height,title,client,type,year&status=eq.published&order=sort_order.asc,created_at.asc",
  );
  if (!response.ok) throw new Error("Could not read the public gallery.");
  return await response.json() as GalleryItem[];
}

export async function listGalleryItems(options?: { publishedOnly?: boolean }) {
  const status = options?.publishedOnly ? "&status=eq.published" : "";
  const response = await galleryRequest(
    `gallery_items?select=${ADMIN_GALLERY_COLUMNS}&order=sort_order.asc,created_at.asc${status}`,
  );

  if (!response.ok) {
    if (response.status === 404 || response.status === 42_701) return null;
    throw new Error(`Could not read gallery items: ${response.status}`);
  }

  return (await response.json()) as AdminGalleryItem[];
}

export async function getGalleryItemById(id: number): Promise<AdminGalleryItem | null> {
  const response = await galleryRequest(`gallery_items?select=${ADMIN_GALLERY_COLUMNS}&id=eq.${id}&limit=1`);
  if (!response.ok) throw new GalleryRequestError("Could not read gallery item.", response.status);

  const rows: unknown = await response.json();
  if (!Array.isArray(rows) || rows.length > 1 || (rows.length === 1 && rows[0]?.id !== id)) {
    throw new Error("Invalid gallery lookup response.");
  }
  return rows[0] ?? null;
}

type GalleryItemUpdate = Partial<Pick<GalleryItem, "title" | "client" | "type" | "year">> & {
  status?: Extract<GalleryStatus, "published" | "archived">;
};

export async function updateGalleryItem(slug: string, values: GalleryItemUpdate, expectedUpdatedAt?: string, expectedId?: number) {
  const identity = expectedId === undefined ? "" : `&id=eq.${expectedId}`;
  const eligibleStatus = values.status ? "&status=in.(published,archived)" : "";
  const version = expectedUpdatedAt ? `&updated_at=eq.${encodeURIComponent(expectedUpdatedAt)}` : "";
  const response = await galleryRequest(`gallery_items?select=${ADMIN_GALLERY_COLUMNS}&slug=eq.${encodeURIComponent(slug)}${identity}${eligibleStatus}${version}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(values),
  });

  if (!response.ok) throw new GalleryRequestError("Could not update gallery item.", response.status);
  return (await response.json()) as AdminGalleryItem[];
}

export async function createGalleryItem(item: GalleryItem) {
  const response = await galleryRequest("rpc/create_gallery_item", {
    method: "POST",
    body: JSON.stringify({
      item_slug: item.slug,
      item_extension: item.extension,
      item_width: item.width,
      item_height: item.height,
      item_title: item.title,
      item_client: item.client,
      item_type: item.type,
      item_year: item.year,
    }),
  });

  if (!response.ok) throw new GalleryRequestError("Could not create gallery item.", response.status);
  return (await response.json()) as GalleryRow[];
}

export async function getGalleryItem(slug: string) {
  const response = await galleryRequest(
    `gallery_items?select=*&slug=eq.${encodeURIComponent(slug)}&limit=1`,
  );
  if (!response.ok) throw new GalleryRequestError("Could not check gallery item.", response.status);
  return ((await response.json()) as GalleryRow[])[0] ?? null;
}

export async function galleryUploadIsConfigured() {
  const response = await galleryRequest("", {
    headers: { Accept: "application/openapi+json" },
  });
  if (!response.ok) throw new GalleryRequestError("Could not check gallery setup.", response.status);
  const schema = (await response.json()) as { paths?: Record<string, unknown> };
  return Boolean(schema.paths?.["/rpc/reserve_gallery_upload"]);
}

export async function deleteProcessingGalleryItem(slug: string) {
  const response = await galleryRequest(
    `gallery_items?slug=eq.${encodeURIComponent(slug)}&status=eq.processing`,
    { method: "DELETE" },
  );
  if (!response.ok) throw new GalleryRequestError("Could not clean up gallery item.", response.status);
}

export async function moveGalleryItem(slug: string, direction: "up" | "down") {
  const response = await galleryRequest("rpc/move_gallery_item", {
    method: "POST",
    body: JSON.stringify({ item_slug: slug, direction }),
  });

  if (!response.ok) throw new GalleryRequestError("Could not reorder gallery item.", response.status);
  return (await response.json()) as GalleryRow[];
}

export async function reserveGalleryUpload(sessionId: string, item: GalleryItem) {
  const response = await galleryRequest("rpc/reserve_gallery_upload", {
    method: "POST", body: JSON.stringify({ session_id: sessionId, item }),
  });
  if (!response.ok) throw new GalleryRequestError("Could not reserve gallery upload.", response.status);
  return ((await response.json()) as GalleryRow[])[0];
}

export async function enqueueGalleryProcessing(sessionId: string) {
  if (process.env.HLS_JOBS_ENABLED !== "true") return;
  const response = await galleryRequest("rpc/enqueue_gallery_processing", {
    method: "POST", body: JSON.stringify({ session_id: sessionId }), signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new GalleryRequestError("Could not queue gallery processing.", response.status);
}
