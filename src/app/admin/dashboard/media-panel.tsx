"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { mediaBytes, mediaConfirmation, type MediaEntry, type MediaInventory } from "@/lib/media-library";
import { Action, Field, Notice } from "@/lib/shared-cms/react";
import { AdminSessionExpiredError, requestAdminJson } from "./admin-api";
import { SharedMediaLibrary } from "./shared-media-library";

export function MediaPanel({ visible, revision, removalBlocked, onBusyChange, onSessionExpired, sharedMediaEnabled }: {
  visible: boolean;
  revision: number;
  removalBlocked: boolean;
  onBusyChange: (busy: boolean) => void;
  onSessionExpired: () => void;
  sharedMediaEnabled: boolean;
}) {
  const [inventory, setInventory] = useState<MediaInventory | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [filter, setFilter] = useState("all");
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const operation = useRef(false);
  const requestedRevision = useRef<number | null>(null);

  const begin = useCallback(() => { operation.current = true; setBusy(true); onBusyChange(true); }, [onBusyChange]);
  const end = useCallback(() => { operation.current = false; setBusy(false); onBusyChange(false); }, [onBusyChange]);
  const reportError = useCallback((failure: unknown, fallback: string, setMessage: (message: string) => void = setError) => {
    if (failure instanceof AdminSessionExpiredError) {
      onSessionExpired();
      return;
    }
    setMessage(failure instanceof Error ? failure.message : fallback);
  }, [onSessionExpired]);

  const refresh = useCallback(async () => {
    if (operation.current) return;
    begin();
    setError("");
    setMessage("");
    setInventory(null);
    setSelected("");
    setConfirmation("");
    try {
      const result = await requestAdminJson<MediaInventory>("/api/admin/media");
      setInventory(result);
      setNeedsRefresh(false);
    } catch (failure) {
      setNeedsRefresh(true);
      reportError(failure, "Could not inspect media. Refresh to try again.");
    } finally { end(); }
  }, [begin, end, reportError]);

  useEffect(() => {
    if (visible && requestedRevision.current !== revision) {
      requestedRevision.current = revision;
      void refresh();
    }
  }, [visible, revision, refresh]);

  async function remove(entry: MediaEntry) {
    if (operation.current || removalBlocked || needsRefresh || !entry.deleteToken || confirmation !== mediaConfirmation(entry)) return;
    begin();
    setError("");
    setMessage("");
    try {
      const receipt = await requestAdminJson<{ removed?: boolean } | null>("/api/admin/media", {
        method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: entry.id, token: entry.deleteToken, confirmation }),
      });
      if (receipt?.removed !== true) throw new Error("Removal could not be verified.");
      setInventory(current => current ? { ...current, entries: current.entries.filter(item => item.id !== entry.id) } : current);
      setMessage("Expired upload permanently removed. Gallery clips and playback files are unchanged.");
    } catch (failure) {
      reportError(failure, "Removal could not be verified. Refresh Media before doing anything else.");
    } finally {
      // No automatic destructive retry, even when a response was lost.
      setSelected("");
      setConfirmation("");
      setNeedsRefresh(true);
      end();
    }
  }

  const entries = inventory?.entries.filter(entry => filter === "all" || entry.status === filter) ?? [];
  return (
    <section hidden={!visible} aria-labelledby="media-heading">
      <div className="cms-section-header cms-stack">
        <h1 id="media-heading" className="clip-heading">Media</h1>
        <p className="cms-note">Originals, posters and playback files.</p>
      </div>
      <div className="cms-row">
        <button type="button" className="cms-link" disabled={busy} onClick={() => void refresh()}>{busy ? "Inspecting media…" : "Refresh Media"}</button>
        {sharedMediaEnabled ? <a className="clip-link" href="#shared-media-heading">Shared catalogue</a> : null}
      </div>
      {busy ? <Notice>Checking media…</Notice> : null}
      {error ? <Notice error>{error}</Notice> : null}
      {message ? <Notice>{message}</Notice> : null}
      {needsRefresh && inventory ? <Notice>Select Refresh Media before removing another file.</Notice> : null}
      {inventory?.deletionEnabled && removalBlocked ? <Notice>Finish edits and uploads before removing files.</Notice> : null}
      {inventory && !inventory.deletionEnabled ? <Notice>Media is view-only.</Notice> : null}
      {inventory ? <div className="cms-toolbar" role="group" aria-label="Filter media">
        {[
          ["all", "All media"], ["registered", "Registered / in use"], ["eligible", "Verified unused"], ["blocked", "Uncertain / protected"],
        ].map(([value, label]) => <Action key={value} disabled={busy} aria-pressed={filter === value} onClick={() => { setFilter(value); setSelected(""); setConfirmation(""); }}>{label} · {value === "all" ? inventory.entries.length : inventory.entries.filter(entry => entry.status === value).length}</Action>)}
      </div> : null}
      {inventory && !entries.length ? <Notice>{inventory.entries.length ? "No media matches this filter." : "No uploads yet."}</Notice> : null}
      <div className="cms-stack" aria-busy={busy}>
        {entries.map(entry => <article key={entry.id} className="clip-entry media-entry" aria-label={`Media: ${entry.title}`}>
          <div className="cms-row">
            <h2 className="clip-heading">{entry.title}</h2>
            <span className="clip-state">{entry.galleryStatus ?? (entry.status === "eligible" ? "Verified unused" : "Protected")}</span>
          </div>
          <p className="cms-note">{entry.reason}</p>
          <p className="cms-note">{entry.dimensions ? `${entry.dimensions} · ` : ""}{entry.files.length} {entry.files.length === 1 ? "file" : "files"} · {entry.files.some(file => file.size === null) ? "Total size unavailable" : mediaBytes(entry.files.reduce((sum, file) => sum + (file.size ?? 0), 0))}</p>
          <div className="cms-actions">
            {entry.status === "registered" && entry.slug && entry.galleryStatus === "published" ? <a className="clip-link" href={`/?video=${encodeURIComponent(entry.slug)}`} target="_blank" rel="noopener noreferrer">Open public room</a> : null}
            {entry.originalUrl ? <a className="clip-link" href={entry.originalUrl} target="_blank" rel="noopener noreferrer">Open original</a> : null}
            {entry.posterUrl ? <a className="clip-link" href={entry.posterUrl} target="_blank" rel="noopener noreferrer">Open poster</a> : null}
            {entry.streamUrl ? <a className="clip-link" href={entry.streamUrl} target="_blank" rel="noopener noreferrer">Inspect playback manifest</a> : null}
          </div>
          <details>
            <summary>File metadata ({entry.files.length})</summary>
            {!entry.files.length ? <p className="cms-note">No files found. The clip is still protected.</p> : null}
            <ul className="media-files">
              {entry.files.map(file => <li key={file.key}>
                <p><code>{file.key}</code></p>
                <p className="cms-note">{mediaBytes(file.size)} · {file.contentType ?? "Unknown file type"}</p>
                <p className="cms-note">Modified: {file.modified ?? "Unavailable"} · ETag: <code>{file.etag ?? "Unavailable"}</code></p>
              </li>)}
            </ul>
          </details>
          {entry.status === "eligible" ? <div>
            {selected !== entry.id ? <Action disabled={busy || removalBlocked || needsRefresh || !entry.deleteToken} onClick={() => { setSelected(entry.id); setConfirmation(""); }}>Review permanent removal</Action> : (
              <form className="cms-stack media-removal" onSubmit={event => { event.preventDefault(); void remove(entry); }}>
                <p>This permanently deletes the expired upload shown above. You can’t undo this. No final master, poster or playback files exist for this upload.</p>
                <Field label="Deletion confirmation" hint={`Type exactly: ${mediaConfirmation(entry)}`}>
                  <input autoFocus value={confirmation} disabled={busy || removalBlocked} autoComplete="off" spellCheck={false} onChange={event => setConfirmation(event.target.value)} />
                </Field>
                <div className="cms-actions">
                  <Action type="submit" tone="danger" disabled={busy || removalBlocked || confirmation !== mediaConfirmation(entry)}>Delete permanently</Action>
                  <Action disabled={busy} onClick={() => { setSelected(""); setConfirmation(""); }}>Cancel removal</Action>
                </div>
              </form>
            )}
          </div> : null}
        </article>)}
      </div>
      {visible && sharedMediaEnabled ? <SharedMediaLibrary reportError={reportError} /> : null}
    </section>
  );
}
