import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { DeleteObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";

import { buildImagePublicUrl, buildMediaPublicUrl } from "@/lib/media/config";
import { portfolioImageBasePath } from "@/lib/portfolio/config";
import type { AdminGalleryItem } from "@/lib/gallery";
import { mediaConfirmation, type MediaEntry, type MediaFile, type MediaInventory } from "@/lib/media-library";
import { getSupabaseUrl } from "@/lib/supabase/config";
import { headObject, listObjects, r2Bucket, r2Configuration } from "../../media-worker/r2.mjs";

const EXPIRED_AFTER = 48 * 60 * 60 * 1000;
const REVIEW_LIFETIME = 10 * 60 * 1000;
const SLUG = "[a-z0-9]+(?:-[a-z0-9]+)*";
const UUID = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
type Reference = AdminGalleryItem & { upload_session_id: string | null };
type ObjectInfo = { Key?: string; Size?: number; LastModified?: Date; ETag?: string };
type SourceInfo = {
  ContentLength?: number; LastModified?: Date; ETag?: string; ContentType?: string;
  Metadata?: Record<string, string>;
};

function prefix() {
  const path = portfolioImageBasePath().replace(/^\/+|\/+$/g, "");
  if (!path || path.split("/").some(part => !/^[a-zA-Z0-9_-]+$/.test(part))) throw new Error("Invalid media prefix.");
  return path;
}

// Counted, paginated reads fail closed on missing schema, caps and malformed rows.
// Every registered row blocks deletion, so pending jobs (FK to gallery_items) do too.
async function references(): Promise<Reference[]> {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Missing gallery configuration.");
  const rows: Reference[] = [];
  let total: number | undefined;
  do {
    const response = await fetch(`${getSupabaseUrl()}/rest/v1/gallery_items?select=slug,extension,width,height,title,client,type,year,status,sort_order,processing_error,upload_session_id&order=id.asc&limit=1000&offset=${rows.length}`, {
      headers: { apikey: key, authorization: `Bearer ${key}`, Prefer: "count=exact" },
      cache: "no-store",
    });
    const count = response.headers.get("content-range")?.match(/\/(\d+)$/)?.[1];
    const page: Reference[] = await response.json();
    if (!response.ok || count === undefined || !Array.isArray(page)) throw new Error("Could not verify every gallery reference.");
    const nextTotal = Number(count);
    if (total !== undefined && total !== nextTotal) throw new Error("Gallery changed during inspection. Refresh Media.");
    total = nextTotal;
    if (!Number.isSafeInteger(total) || total < 0) throw new Error("Incomplete gallery references.");
    if (page.some(row => !row || !new RegExp(`^${SLUG}$`).test(row.slug) || typeof row.extension !== "string" ||
      !["published", "archived", "processing", "failed"].includes(row.status) ||
      !(row.upload_session_id === null || typeof row.upload_session_id === "string"))) throw new Error("Incomplete gallery references.");
    if ((!page.length && rows.length < total) || rows.length + page.length > total) throw new Error("Incomplete gallery references.");
    rows.push(...page);
  } while (rows.length < total);
  return rows;
}

async function referenceExists(slug: string, session: string) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  // Exact identity lookup also covers a row that moved between inventory pages.
  // Both values were matched against strict slug/UUID patterns above.
  const response = await fetch(`${getSupabaseUrl()}/rest/v1/gallery_items?select=id&or=(slug.eq.${slug},upload_session_id.eq.${session})&limit=1`, {
    headers: { apikey: key, authorization: `Bearer ${key}` }, cache: "no-store",
  });
  const rows: unknown = await response.json();
  if (!response.ok || !Array.isArray(rows)) throw new Error("Could not verify upload references.");
  return rows.length > 0;
}

function file(object: ObjectInfo, source?: SourceInfo | null): MediaFile {
  return {
    key: object.Key!, size: source?.ContentLength ?? object.Size ?? null,
    modified: source?.LastModified?.toISOString() ?? object.LastModified?.toISOString() ?? null,
    etag: source?.ETag ?? object.ETag ?? null, contentType: source?.ContentType ?? null,
  };
}

function fingerprint(entry: MediaEntry) {
  return createHash("sha256").update(JSON.stringify({ endpoint: r2Configuration().endpoint, slug: entry.slug, files: entry.files })).digest("hex");
}

function deletionEnabled() { return process.env.CMS_MEDIA_DELETE_ENABLED === "true"; }

function tokenFor(entry: MediaEntry) {
  const payload = Buffer.from(JSON.stringify({
    id: entry.id, bucket: r2Bucket(), fingerprint: fingerprint(entry), expires: Date.now() + REVIEW_LIFETIME,
  })).toString("base64url");
  return `${payload}.${createHmac("sha256", r2Configuration().secretAccessKey).update(payload).digest("base64url")}`;
}

function verifyToken(token: unknown, id: string) {
  if (typeof token !== "string" || token.length > 4096) throw new Error("Refresh Media before confirming deletion.");
  const [payload, mac, extra] = token.split(".");
  const expected = createHmac("sha256", r2Configuration().secretAccessKey).update(payload ?? "").digest();
  const supplied = Buffer.from(mac ?? "", "base64url");
  if (extra !== undefined || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error("Refresh Media before confirming deletion.");
  const review = JSON.parse(Buffer.from(payload, "base64url").toString());
  if (review.id !== id || review.bucket !== r2Bucket() || !Number.isFinite(review.expires) ||
    review.expires < Date.now() || review.expires > Date.now() + REVIEW_LIFETIME) throw new Error("The media review expired. Refresh Media.");
  return review as { fingerprint: string };
}

export async function inspectMedia(): Promise<MediaInventory> {
  const base = prefix();
  const [objects, rows] = await Promise.all([listObjects(`${base}/`) as Promise<ObjectInfo[]>, references()]);
  const groups = new Map<string, MediaEntry>();
  for (const row of rows) groups.set(`clip:${row.slug}`, {
    id: `clip:${row.slug}`, slug: row.slug, title: row.title, status: "registered",
    galleryStatus: row.status, dimensions: `${row.width} × ${row.height}`,
    reason: row.status === "archived"
      ? "Registered and in use. Archived clips keep public direct links; archiving is not deletion."
      : "Registered and in use. Masters and derivatives are protected, including processing and failed clips.",
    files: [], originalUrl: null, posterUrl: null, streamUrl: null,
  });
  for (const object of objects) {
    if (!object.Key?.startsWith(`${base}/`)) throw new Error("Invalid storage listing.");
    const relative = object.Key.slice(base.length + 1);
    const incoming = new RegExp(`^incoming/(${UUID})\\.(mov|mp4)$`).exec(relative);
    const source = new RegExp(`^(${SLUG})\\.(mov|mp4)$`).exec(relative);
    const derived = new RegExp(`^(?:posters/(${SLUG})\\.jpg|streams/(${SLUG})/.+)$`).exec(relative);
    const slug = source?.[1] ?? derived?.[1] ?? derived?.[2] ?? null;
    const id = slug ? `clip:${slug}` : `object:${object.Key}`;
    let entry = groups.get(id);
    if (!entry) {
      entry = {
        id, slug, title: slug ?? relative, status: "blocked", galleryStatus: null, dimensions: null,
        reason: incoming ? "Checking expired incoming upload." : "Not verified unused. Finalized sources may be scanned by the worker; ownership or references are uncertain.",
        files: [], originalUrl: null, posterUrl: null, streamUrl: null,
      };
      groups.set(id, entry);
    }
    // Only sources need a HEAD; derived file metadata is honestly limited to LIST.
    const info: SourceInfo | null = source || incoming ? await headObject(object.Key) : null;
    entry.files.push(file(object, info));
    if (source) entry.originalUrl = buildMediaPublicUrl(object.Key);
    if (relative === `posters/${slug}.jpg`) entry.posterUrl = buildImagePublicUrl(object.Key);
    if (relative === `streams/${slug}/master.m3u8`) entry.streamUrl = buildMediaPublicUrl(object.Key);
    if (incoming) {
      const destination = info?.Metadata?.["destination-key"];
      const match = typeof destination === "string" && destination.startsWith(`${base}/`)
        ? new RegExp(`^(${SLUG})\\.(mov|mp4)$`).exec(destination.slice(base.length + 1)) : null;
      const destinationSlug = match?.[1];
      const registered = rows.some(row => row.upload_session_id === incoming[1] || row.slug === destinationSlug);
      const related = destinationSlug && objects.some(candidate =>
        candidate.Key === destination ||
        (new RegExp(`^${SLUG}\\.(mov|mp4)$`).test(candidate.Key?.slice(base.length + 1) ?? "") && candidate.Key?.startsWith(`${base}/${destinationSlug}.`)) ||
        candidate.Key === `${base}/posters/${destinationSlug}.jpg` ||
        candidate.Key?.startsWith(`${base}/streams/${destinationSlug}/`));
      const stable = info?.ETag && /^"[^"\r\n]+"$/.test(info.ETag) && object.ETag === info.ETag &&
        info.LastModified?.getTime() === object.LastModified?.getTime() &&
        info.ContentLength === object.Size && Number.isSafeInteger(info.ContentLength) && info.ContentLength! > 0;
      const expired = info?.LastModified && info.LastModified.getTime() < Date.now() - EXPIRED_AFTER;
      const owned = match && match[2] === incoming[2] && info?.Metadata?.["upload-session-id"] === incoming[1] &&
        info.ContentType === (incoming[2] === "mov" ? "video/quicktime" : "video/mp4");
      entry.slug = destinationSlug ?? null;
      const exactReference = stable && expired && owned && !registered && !related
        ? await referenceExists(destinationSlug!, incoming[1]) : false;
      entry.status = stable && expired && owned && !registered && !related && !exactReference ? "eligible" : "blocked";
      entry.reason = entry.status === "eligible"
        ? "Verified unused expired incoming original (older than 48 hours). No registered clip, final master, poster or stream exists."
        : registered || exactReference ? "Registered upload or destination: protected, including active jobs and retry recovery."
          : related ? "Final master or derivatives exist: ownership, processing or recovery is uncertain."
            : "Protected: recent/active upload, missing ownership metadata, changed object or unverifiable expiry.";
    }
  }
  const entries = [...groups.values()];
  for (const entry of entries) {
    entry.files.sort((a, b) => a.key.localeCompare(b.key));
    if (entry.status === "eligible" && deletionEnabled()) entry.deleteToken = tokenFor(entry);
  }
  return { entries, deletionEnabled: deletionEnabled() };
}

export async function removeUnusedMedia(body: unknown) {
  if (!deletionEnabled()) throw new Error("Media deletion is disabled. Inspection remains available.");
  if (!body || typeof body !== "object") throw new Error("A reviewed file and explicit confirmation are required.");
  const values = body as Record<string, unknown>;
  if (typeof values.id !== "string" || values.id.length > 1024) throw new Error("Invalid media identity.");
  const review = verifyToken(values.token, values.id);
  // Never trust the browser's eligibility, paths, metadata or file count.
  const inventory = await inspectMedia();
  const entry = inventory.entries.find(candidate => candidate.id === values.id);
  if (!entry || entry.status !== "eligible" || entry.files.length !== 1 || fingerprint(entry) !== review.fingerprint) throw new Error("Media changed or is no longer eligible. Refresh Media.");
  if (values.confirmation !== mediaConfirmation(entry)) throw new Error("Type the exact deletion confirmation.");
  // The only eligible key is immutable through the editor: its 24-hour signed
  // session has expired. Never delete a final source, registered row or derivative.
  // Conditional DELETE support must be accepted against the target before enabling.
  const config = r2Configuration();
  // The shared SDK client retries transient failures by default. A destructive
  // request gets its own one-attempt client so lost responses remain uncertain.
  const client = new S3Client({
    region: "auto", endpoint: config.endpoint, maxAttempts: 1,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
  try {
    const target = { Bucket: config.bucket, Key: entry.files[0].key };
    await client.send(new DeleteObjectCommand({ ...target, IfMatch: entry.files[0].etag! }));
    try {
      await client.send(new HeadObjectCommand(target));
    } catch (error) {
      const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (failure?.$metadata?.httpStatusCode === 404 && (failure.name === "NotFound" || failure.name === "NoSuchKey")) return { removed: true };
      throw error;
    }
    throw new Error("Could not verify removal. Refresh Media; do not retry blindly.");
  } finally { client.destroy(); }
}
