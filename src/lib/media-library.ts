export type MediaFile = {
  key: string;
  size: number | null;
  modified: string | null;
  etag: string | null;
  contentType: string | null;
};

export type MediaEntry = {
  id: string;
  title: string;
  slug: string | null;
  status: "registered" | "eligible" | "blocked";
  galleryStatus: string | null;
  dimensions: string | null;
  reason: string;
  files: MediaFile[];
  originalUrl: string | null;
  posterUrl: string | null;
  streamUrl: string | null;
  deleteToken?: string;
};

export type MediaInventory = {
  entries: MediaEntry[];
  deletionEnabled: boolean;
};

export function mediaBytes(bytes: number | null) {
  if (bytes === null) return "Size unavailable";
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes < 1024 ** 2 ? "KiB" : bytes < 1024 ** 3 ? "MiB" : "GiB";
  const divisor = unit === "KiB" ? 1024 : unit === "MiB" ? 1024 ** 2 : 1024 ** 3;
  return `${(bytes / divisor).toFixed(1)} ${unit}`;
}

export function mediaConfirmation(entry: Pick<MediaEntry, "files">) {
  return `DELETE ${entry.files[0]?.key.split("/").pop() ?? ""}`;
}
