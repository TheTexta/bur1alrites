"use client";

import { Film, LoaderCircle, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { attachHlsStream, type HlsStreamController } from "@/lib/hls-stream";
import {
  buildPortfolioStreamManifestPath,
  buildPortfolioVideoPosterPath,
} from "@/lib/portfolio/config";
import {
  buildMediaPublicUrl,
  buildImagePublicUrl,
} from "@/lib/media/config";
import type { AdminGalleryItem } from "@/lib/gallery";
import { Action } from "@/lib/shared-cms/react";

export function AdminVideoPreview({ item }: { item: AdminGalleryItem }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controllerRef = useRef<HlsStreamController | null>(null);
  const generation = useRef({ value: 0 });
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const playable = item.status === "published" || item.status === "archived";

  useEffect(() => {
    const video = videoRef.current;
    const requests = generation.current;
    return () => {
      requests.value++;
      controllerRef.current?.destroy();
      video?.pause();
    };
  }, []);

  async function startPreview() {
    const video = videoRef.current;
    if (!video || loading) return;
    const requestId = ++generation.current.value;

    setLoading(true);
    setError("");
    try {
      controllerRef.current?.destroy();
      const controller = await attachHlsStream(
        video,
        buildMediaPublicUrl(buildPortfolioStreamManifestPath(item.slug)),
        { startLevel: 0, onFatalError: () => {
          if (requestId !== generation.current.value) return;
          generation.current.value++;
          video.pause();
          controllerRef.current?.destroy();
          controllerRef.current = null;
          setError("Playback could not load. Retry the preview; the source master is unchanged.");
          setActive(false);
          setLoading(false);
        } },
      );
      if (requestId !== generation.current.value) { controller.destroy(); return; }
      controllerRef.current = controller;
      setActive(true);
      await video.play();
    } catch {
      if (requestId !== generation.current.value) return;
      controllerRef.current?.destroy();
      controllerRef.current = null;
      setActive(false);
      setError("Playback could not load. Retry the preview; the source master is unchanged.");
    } finally {
      if (requestId === generation.current.value) setLoading(false);
    }
  }

  if (!playable) {
    return (
      <div
        role="img"
        aria-label={`${item.title} preview unavailable while ${item.status}`}
        className="clip-preview clip-preview-empty"
      >
        <div>
          {item.status === "processing" ? (
            <LoaderCircle aria-hidden="true" className="mx-auto animate-spin" size={22} />
          ) : (
            <Film aria-hidden="true" className="mx-auto" size={22} />
          )}
          <p>
            {item.status === "processing" ? "Preview processing" : "Preview unavailable"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="cms-stack">
    <div className="clip-preview">
      <video
        ref={videoRef}
        playsInline
        preload="none"
        controls={active}
        poster={buildImagePublicUrl(
          buildPortfolioVideoPosterPath(item.slug),
          { width: 960, quality: 75 },
        )}
        aria-label={`${item.title} video preview`}
      />
      {!active ? (
        <button
          type="button"
          aria-label={`Play preview for ${item.title}`}
          title="Play preview"
          disabled={loading}
          onClick={() => void startPreview()}
          className="clip-play"
        >
          <span>
            {loading ? <LoaderCircle aria-hidden="true" className="animate-spin" size={20} /> : <Play aria-hidden="true" size={20} fill="currentColor" />}
          </span>
        </button>
      ) : null}
      {error ? (
        <p role="alert" className="clip-preview-error">
          {error}
        </p>
      ) : null}
    </div>
    <div className="cms-actions">
      <a className="clip-link" href={buildImagePublicUrl(buildPortfolioVideoPosterPath(item.slug), { width: 960, quality: 90 })} target="_blank" rel="noopener noreferrer">Inspect generated poster</a>
      {error ? <Action disabled={loading} onClick={() => void startPreview()}>Retry playback</Action> : null}
      {active ? <Action onClick={() => { generation.current.value++; videoRef.current?.pause(); controllerRef.current?.destroy(); controllerRef.current = null; setActive(false); setLoading(false); }}>Stop preview</Action> : null}
    </div>
    </div>
  );
}
