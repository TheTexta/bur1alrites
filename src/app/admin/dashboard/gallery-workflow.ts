import type { AdminGalleryItem } from "@/lib/gallery";

// The existing server supports adjacent moves only. A drop uses that same guarded
// RPC in order; each response is authoritative and a failure stops further moves.
export async function moveToPosition(
  items: AdminGalleryItem[],
  slug: string,
  target: number,
  move: (slug: string, direction: "up" | "down") => Promise<AdminGalleryItem[]>,
) {
  let current = items;
  if (!Number.isInteger(target) || target < 0 || target >= current.length) return current;
  for (let step = 0; step < items.length; step++) {
    const position = current.findIndex(item => item.slug === slug);
    if (position < 0 || position === target) return current;
    current = await move(slug, position > target ? "up" : "down");
  }
  throw new Error("The gallery changed while moving this clip. Refresh the order before trying again.");
}

export function sourceFileError(file: Pick<File, "name" | "size">) {
  if (!/\.(mov|mp4)$/i.test(file.name)) return "Choose a MOV or MP4 source video.";
  if (!file.size) return "This file is empty. Choose the original source video.";
  if (file.size > 5 * 1024 ** 3) return "This source exceeds 5 GiB. Choose a MOV or MP4 up to 5 GiB.";
  return "";
}
