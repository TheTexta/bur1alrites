import type { GallerySceneItem } from "./gallery-three";

export const OPEN_ROOM_EVENT = "portfolio:open-room";

export type RoomVideo = Pick<GallerySceneItem, "title" | "client" | "type" | "year" | "width" | "height"> & {
  manifestUrl: string;
  posterUrl: string;
  label: string;
};

export function galleryLabel(item: GallerySceneItem) {
  return `${item.title}, ${item.client}, ${item.type}, ${item.year}`;
}

export function roomVideoFromItem(item: GallerySceneItem): RoomVideo | null {
  const { manifestUrl, previewUrl, title, client, type, year, width, height } = item;
  if (!manifestUrl) return null;
  return { manifestUrl, posterUrl: previewUrl, label: galleryLabel(item), title, client, type, year, width, height };
}

export function openVideoRoom(detail: RoomVideo) {
  window.dispatchEvent(new CustomEvent<RoomVideo>(OPEN_ROOM_EVENT, { detail }));
}
