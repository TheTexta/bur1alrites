"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { mediaBytes, mediaConfirmation, type MediaEntry, type MediaInventory } from "@/lib/media-library";
import { Action, Field, Notice } from "@/lib/shared-cms/react";
import { AdminSessionExpiredError, requestAdminJson } from "./admin-api";

export function MediaPanel({ visible, removalBlocked, onBusyChange }: {
  visible: boolean;
  removalBlocked: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const router = useRouter();
  const [inventory, setInventory] = useState<MediaInventory | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [filter, setFilter] = useState("all");
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const operation = useRef(false);
  const requested = useRef(false);

  const begin = useCallback(() => { operation.current = true; setBusy(true); onBusyChange(true); }, [onBusyChange]);
  const end = useCallback(() => { operation.current = false; setBusy(false); onBusyChange(false); }, [onBusyChange]);
  const reportError = useCallback((failure: unknown, fallback: string) => {
    if (failure instanceof AdminSessionExpiredError) {
      router.replace("/admin?expired=1&next=/admin/dashboard");
      return;
    }
    setError(failure instanceof Error ? failure.message : fallback);
  }, [router]);

  const refresh = useCallback(async () => {
    if (operation.current) return;
    begin();
    setError("");
    setSelected("");
    setConfirmation("");
    try {
      const result = await requestAdminJson<MediaInventory>("/api/admin/media");
      setInventory(result);
      setNeedsRefresh(false);
    } catch (failure) {
      setInventory(null);
      setNeedsRefresh(true);
      reportError(failure, "Could not inspect media. Refresh to try again.");
    } finally { end(); }
  }, [begin, end, reportError]);

  useEffect(() => {
    if (visible && !requested.current) {
      requested.current = true;
      void refresh();
    }
  }, [visible, refresh]);

  async function remove(entry: MediaEntry) {
    if (operation.current || removalBlocked || needsRefresh || !entry.deleteToken || confirmation !== mediaConfirmation(entry)) return;
    begin();
    setError("");
    setMessage("");
    try {
      await requestAdminJson("/api/admin/media", {
        method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: entry.id, token: entry.deleteToken, confirmation }),
      });
      setInventory(current => current ? { ...current, entries: current.entries.filter(item => item.id !== entry.id) } : current);
      setMessage("Expired incoming original permanently removed. No gallery clip or derivative was changed.");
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
        <p className="cms-note">Inspect editor storage: originals, generated posters and playback files. Bundled assets and external embeds are not included.</p>
        <p className="cms-note">Every registered clip is in use, including archived clips with public direct links and processing or failed clips. Only verified unused expired incoming uploads can be removed. Finalized orphan files need operator reconciliation because the worker may still use them.</p>
      </div>
      <div className="cms-row">
        <p className="cms-note">{inventory ? `${inventory.entries.length} media groups inspected.` : "A complete storage and gallery read is required."}</p>
        <button type="button" className="cms-link" disabled={busy} onClick={() => { setMessage(""); void refresh(); }}>{busy ? "Inspecting media…" : "Refresh Media"}</button>
      </div>
      {busy ? <Notice>Checking media. Keep this page open.</Notice> : null}
      {error ? <Notice error>{error}</Notice> : null}
      {message ? <Notice>{message}</Notice> : null}
      {needsRefresh ? <Notice>Refresh Media to obtain a new review before any further removal. Do not blindly retry an uncertain deletion.</Notice> : null}
      {removalBlocked ? <Notice>Removal is locked while gallery edits, a selected source, an upload retry or other editor work remains. Your work is preserved when switching sections.</Notice> : null}
      {inventory && !inventory.deletionEnabled ? <Notice>Permanent removal is disabled by server configuration. Inspection is available; target-specific conditional deletion must be verified before enabling it.</Notice> : null}
      {inventory ? <div className="cms-toolbar" role="group" aria-label="Filter media">
        {[
          ["all", "All media"], ["registered", "Registered / in use"], ["eligible", "Verified unused"], ["blocked", "Uncertain / protected"],
        ].map(([value, label]) => <Action key={value} disabled={busy} aria-pressed={filter === value} onClick={() => { setFilter(value); setSelected(""); setConfirmation(""); }}>{label} · {value === "all" ? inventory.entries.length : inventory.entries.filter(entry => entry.status === value).length}</Action>)}
      </div> : null}
      {inventory && !entries.length ? <Notice>{inventory.entries.length ? "No media matches this filter." : "No editor-managed media or registered clips were found."}</Notice> : null}
      <div className="cms-stack" aria-busy={busy}>
        {entries.map(entry => <article key={entry.id} className="clip-entry media-entry" aria-label={`Media: ${entry.title}`}>
          <div className="cms-row">
            <h2 className="clip-heading">{entry.title}</h2>
            <span className="clip-state">{entry.galleryStatus ?? (entry.status === "eligible" ? "Verified unused" : "Protected")}</span>
          </div>
          <p className="cms-note">{entry.reason}</p>
          <p className="cms-note">{entry.dimensions ? `${entry.dimensions} · ` : ""}{entry.files.length} files · {entry.files.some(file => file.size === null) ? "Total size unavailable" : mediaBytes(entry.files.reduce((sum, file) => sum + (file.size ?? 0), 0))}</p>
          <div className="cms-actions">
            {entry.status === "registered" && entry.slug && ["published", "archived"].includes(entry.galleryStatus ?? "") ? <a className="clip-link" href={`/?video=${encodeURIComponent(entry.slug)}`} target="_blank" rel="noopener noreferrer">Open public direct link</a> : null}
            {entry.originalUrl ? <a className="clip-link" href={entry.originalUrl} target="_blank" rel="noopener noreferrer">Inspect original master</a> : null}
            {entry.posterUrl ? <a className="clip-link" href={entry.posterUrl} target="_blank" rel="noopener noreferrer">Inspect generated poster</a> : null}
            {entry.streamUrl ? <a className="clip-link" href={entry.streamUrl} target="_blank" rel="noopener noreferrer">Inspect playback manifest</a> : null}
          </div>
          <details>
            <summary>File metadata ({entry.files.length})</summary>
            {!entry.files.length ? <p className="cms-note">No storage objects found. The registered row is still protected; nothing can be deleted here.</p> : null}
            <ul className="media-files">
              {entry.files.map(file => <li key={file.key}>
                <p><code>{file.key}</code></p>
                <p className="cms-note">{mediaBytes(file.size)} · {file.contentType ?? "Content type not provided by storage listing"}</p>
                <p className="cms-note">Modified: {file.modified ?? "Unavailable"} · ETag: <code>{file.etag ?? "Unavailable"}</code></p>
              </li>)}
            </ul>
          </details>
          {entry.status === "eligible" ? <div>
            {selected !== entry.id ? <Action disabled={busy || removalBlocked || needsRefresh || !entry.deleteToken} onClick={() => { setSelected(entry.id); setConfirmation(""); }}>Review permanent removal</Action> : (
              <form className="cms-stack media-removal" onSubmit={event => { event.preventDefault(); void remove(entry); }}>
                <p>This permanently deletes the expired incoming original listed above. There is no undo. No final master, poster or playback derivative exists for this upload.</p>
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
    </section>
  );
}
