"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import type { Asset, MediaList } from "@/lib/dextery-media/dextery-media";
import { attachHlsStream } from "@/lib/hls-stream";
import { mediaBytes } from "@/lib/media-library";
import { Action, Field, Notice } from "@/lib/shared-cms/react";
import { AdminSessionExpiredError, requestAdminJson } from "./admin-api";

const assetsPath = "/api/admin/dextery-media/assets";
const pageSize = 24;

function SharedVideoPreview({ asset, reportError }: { asset: Asset; reportError: ReportError }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [poster, setPoster] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const request = new AbortController();
    const { signal } = request;
    const message = "Preview could not load. Close it and select Preview to try again.";

    async function loadPreview(element: HTMLVideoElement) {
      try {
        const result = await requestAdminJson<{ playbackUrl: string; posterUrl?: string }>(
          `${assetsPath}/${encodeURIComponent(asset.id)}/preview`, { signal },
        );
        signal.throwIfAborted();
        setPoster(result.posterUrl);
        await attachHlsStream(element, result.playbackUrl, {
          signal, startLevel: 0, onFatalError: () => {
            request.abort();
            setLoading(false);
            setError(message);
          },
        });
      } catch (failure) {
        if (!signal.aborted) {
          reportError(failure, message, setError);
          if (failure instanceof AdminSessionExpiredError) setError("Sign in again, then reopen the preview.");
          setLoading(false);
          request.abort();
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }

    void loadPreview(video);
    return () => request.abort();
  }, [asset.id, reportError]);

  return (
    <div className="cms-stack">
      {loading && !error ? <Notice>Preparing preview…</Notice> : null}
      {error ? <Notice error>{error}</Notice> : null}
      <div className="clip-preview shared-video-preview" hidden={loading || Boolean(error)}>
        <video ref={videoRef} controls playsInline muted preload="none" poster={poster} aria-label={`${asset.filename} preview`} />
      </div>
    </div>
  );
}

type ReportError = (failure: unknown, fallback: string, setMessage: (message: string) => void) => void;

export function SharedMediaLibrary({ reportError }: { reportError: ReportError }) {
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<MediaList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function browse(search: string, start: number) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setPreview("");
    try {
      const filters = new URLSearchParams({ kind: "video", limit: String(pageSize), offset: String(start) });
      if (search) filters.set("q", search);
      const result = await requestAdminJson<MediaList>(`${assetsPath}?${filters}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setPage(result);
      setSubmittedQuery(search);
      setOffset(start);
    } catch (failure) {
      if (!controller.signal.aborted) reportError(failure, "Could not load the shared catalogue.", setError);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void browse(query.trim(), 0);
  }

  return (
    <section className="cms-stack clip-help" aria-labelledby="shared-media-heading">
      <h2 id="shared-media-heading" className="clip-heading" tabIndex={-1}>Shared catalogue</h2>
      <form className="cms-stack" onSubmit={search}>
        <Field label="Search shared videos">
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} maxLength={200} />
        </Field>
        <div className="cms-actions">
          <Action type="submit" disabled={busy}>{query.trim() ? "Search" : "Browse shared videos"}</Action>
        </div>
      </form>
      <div className="cms-stack" aria-busy={busy}>
        {busy ? <Notice>Loading shared videos…</Notice> : null}
        {error ? <Notice error>{error}</Notice> : null}
        {page && !page.items.length ? <Notice>No shared videos found.</Notice> : null}
        {page?.items.map(asset => {
          const active = preview === asset.id;
          const playable = asset.previewReady ?? (asset.status === "ready" || asset.status === "published");
          return (
            <article key={asset.id} className="clip-entry media-entry">
              <div className="cms-row">
                <h3 className="clip-heading">{asset.filename}</h3>
                <span className="clip-state" data-state={asset.status}>{asset.status}</span>
              </div>
              <p className="cms-note">{mediaBytes(asset.size)}</p>
              {playable ? <div className="cms-actions">
                <Action aria-expanded={active} disabled={busy} onClick={() => setPreview(active ? "" : asset.id)}>
                  {active ? "Close preview" : "Preview"}
                </Action>
              </div> : null}
              {active ? <SharedVideoPreview asset={asset} reportError={reportError} /> : null}
            </article>
          );
        })}
        {page && (offset > 0 || offset + page.items.length < page.total) ? <nav className="cms-actions" aria-label="Shared catalogue pages">
          <Action disabled={busy || offset === 0} onClick={() => void browse(submittedQuery, offset - pageSize)}>Previous</Action>
          <Action disabled={busy || offset + page.items.length >= page.total} onClick={() => void browse(submittedQuery, offset + pageSize)}>Next</Action>
        </nav> : null}
      </div>
    </section>
  );
}
