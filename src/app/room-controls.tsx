"use client";

import { Pause, Play } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { RoomVideo } from "./video-room-events";

export function togglePlayback(media: HTMLVideoElement) {
  if (media.paused) void media.play().catch(() => {});
  else media.pause();
}

type RoomControlsProps = {
  video: RoomVideo;
  media: HTMLVideoElement;
  native: boolean;
  walking: boolean;
  explore?: () => void;
  close: () => void;
  retry?: () => void;
};

export function RoomControls({ video, media, native, walking, explore, close, retry }: RoomControlsProps) {
  const [idle, setIdle] = useState(false);
  const playback = useSyncExternalStore(
    notify => {
      const events = ["play", "playing", "pause", "waiting", "emptied", "canplay"];
      for (const event of events) media.addEventListener(event, notify);
      return () => {
        for (const event of events) media.removeEventListener(event, notify);
      };
    },
    () => media.paused ? "paused" : media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA ? "playing" : "loading",
  );
  const paused = playback === "paused";
  const PlaybackIcon = paused ? Play : Pause;

  useEffect(() => {
    if (walking) return;
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      if (!paused) timer = setTimeout(() => setIdle(true), 3000);
    };
    const key = (event: KeyboardEvent) => {
      wake();
      if (native || event.repeat || !(event.target instanceof HTMLDialogElement)) return;
      if (event.key === "Enter") explore?.();
      if (event.code !== "Space") return;
      event.preventDefault();
      togglePlayback(media);
    };
    const events = ["pointermove", "pointerdown", "focusin"];
    for (const event of events) window.addEventListener(event, wake);
    window.addEventListener("keydown", key);
    wake();
    return () => {
      clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, wake);
      window.removeEventListener("keydown", key);
    };
  }, [media, native, paused, walking, explore]);

  return (
    <div
      data-idle={!walking && playback === "playing" && idle && !retry ? "" : undefined}
      inert={walking}
      className="room-controls pointer-events-none absolute inset-x-0 top-0 flex h-dvh flex-col justify-between text-[13px] leading-[1.35] transition-opacity duration-300 motion-reduce:transition-none"
    >
      <div className="flex min-h-11 items-center gap-6">
        {explore ? (
          <p className="uppercase text-white/80">
            Mouse to look &middot; WASD to move &middot; Esc to exit
          </p>
        ) : null}
        <button type="button" className="ml-auto text-right" onClick={close}>Close</button>
      </div>
      <div className={`grid grid-cols-[1fr_auto_1fr] items-center gap-3 [overflow-wrap:anywhere] ${native ? "pb-20" : "pb-4"}`}>
        <div>
          <strong>{video.title}</strong>
          <div>{video.client}</div>
        </div>
        <div className="text-center">
          {retry ? (
            <button type="button" onClick={retry}>Retry video</button>
          ) : !native ? (
            <button
              type="button"
              aria-label={paused ? "Play" : "Pause"}
              onClick={() => togglePlayback(media)}
              className="inline-grid place-items-center drop-shadow-md hover:opacity-75"
            >
              <PlaybackIcon aria-hidden="true" size={16} fill="currentColor" strokeWidth={1.5} />
            </button>
          ) : null}
        </div>
        <div className="text-right">
          <div>{video.type}</div>
          <div>{video.year}</div>
        </div>
      </div>
    </div>
  );
}
