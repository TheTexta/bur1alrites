export const OPEN_ROOM_EVENT = "portfolio:open-room";

export type RoomVideo = {
  manifestUrl: string;
  posterUrl: string;
  label: string;
  width: number;
  height: number;
};

export function openVideoRoom(detail: RoomVideo) {
  window.dispatchEvent(new CustomEvent<RoomVideo>(OPEN_ROOM_EVENT, { detail }));
}
