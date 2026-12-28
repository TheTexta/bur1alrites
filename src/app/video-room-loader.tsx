"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import type { GallerySceneItem } from "./gallery-three";
import { OPEN_ROOM_EVENT, openVideoRoom, roomVideoFromItem, type RoomVideo } from "./video-room-events";

const LazyVideoRoom = dynamic(() => import("./video-room").then(module => module.VideoRoom), { ssr: false });

export function VideoRoomLoader({
  preferNativeHls,
  isMobile,
  items,
}: {
  preferNativeHls: boolean;
  isMobile: boolean;
  items: GallerySceneItem[];
}) {
  const [initialVideo, setInitialVideo] = useState<RoomVideo | null>(null);

  useEffect(() => {
    const onOpen = (event: Event) => setInitialVideo((event as CustomEvent<RoomVideo>).detail);
    window.addEventListener(OPEN_ROOM_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ROOM_EVENT, onOpen);
  }, []);

  useEffect(() => {
    const slug = new URLSearchParams(window.location.search).get("video");
    const item = items.find(entry => entry.slug === slug);
    const video = item && roomVideoFromItem(item);
    if (video) openVideoRoom(video);
  }, [items]);

  return initialVideo
    ? <LazyVideoRoom preferNativeHls={preferNativeHls} isMobile={isMobile} initialVideo={initialVideo} />
    : null;
}
