"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { AdminGalleryItem, GalleryStatus } from "@/lib/gallery";
import { Action, Notice, Workspace } from "@/lib/shared-cms/react";

import { AdminRequestError, AdminSessionExpiredError, expiredAdminPath, requestAdminJson } from "./admin-api";
import { AdminHeader } from "./admin-header";
import { GalleryItemEditor, type EditableField } from "./gallery-item-editor";
import { moveToPosition } from "./gallery-workflow";
import { MediaPanel } from "./media-panel";
import { UploadForm, type UploadGuard } from "./upload-form";

type GalleryPatch = Partial<Pick<AdminGalleryItem, EditableField | "status">>;
type SavedGallery = { items: AdminGalleryItem[]; mediaRevision: number };
type Recovery = { kind: "conflict" } | { kind: "unconfirmed"; patch: GalleryPatch } | { kind: "missing" };
type Feedback = { kind: "saving" | "success" | "error"; message: string; recovery?: Recovery };
type View = "gallery" | "upload" | "media";
type Filter = "all" | GalleryStatus;
const editableFields = ["title", "client", "type", "year"] as const;
const filters: Filter[] = ["all", "published", "archived", "processing", "failed"];

function savedGallery(previous: SavedGallery, items: AdminGalleryItem[], invalidate = false): SavedGallery {
  const bySlug = new Map(previous.items.map(item => [item.slug, item]));
  const changed = items.length !== bySlug.size || items.some(item => {
    const before = bySlug.get(item.slug);
    return !before || before.id !== item.id || before.title !== item.title || before.status !== item.status
      || before.width !== item.width || before.height !== item.height || before.extension !== item.extension;
  });
  return { items, mediaRevision: changed || invalidate ? previous.mediaRevision + 1 : previous.mediaRevision };
}

function changes(item: AdminGalleryItem, previous: AdminGalleryItem, unconfirmed?: GalleryPatch) {
  const patch: GalleryPatch = {};
  for (const field of editableFields) {
    if (item[field] !== previous[field] || unconfirmed?.[field] !== undefined) patch[field] = item[field];
  }
  if ((item.status !== previous.status || unconfirmed?.status) && (item.status === "published" || item.status === "archived")) {
    patch.status = item.status;
  }
  return patch;
}

async function requestGallery(path = "/api/admin/gallery", init?: RequestInit) {
  const { items } = await requestAdminJson<{ items: AdminGalleryItem[] }>(path, init);
  if (!Array.isArray(items)) throw new Error("Could not load the gallery. Select Refresh gallery to try again.");
  const ids = new Set<number>();
  for (const item of items) {
    if (!Number.isSafeInteger(item.id) || item.id <= 0 || ids.has(item.id) || !item.updated_at) {
      throw new Error("Could not verify clip identities. Select Refresh gallery to try again.");
    }
    ids.add(item.id);
  }
  return items;
}

function confirmedClip(current: AdminGalleryItem, result: { item: AdminGalleryItem | null }) {
  const saved = result?.item;
  if (!saved?.updated_at || saved.id !== current.id || saved.slug !== current.slug) {
    throw new Error("The server didn’t confirm this clip.");
  }
  return saved;
}

async function readClip(current: AdminGalleryItem) {
  const result = await requestAdminJson<{ item: AdminGalleryItem | null }>(`/api/admin/gallery?id=${current.id}`);
  return result?.item === null ? null : confirmedClip(current, result);
}

async function patchClip(current: AdminGalleryItem, patch: GalleryPatch) {
  const result = await requestAdminJson<{ item: AdminGalleryItem }>(
    `/api/admin/gallery/${encodeURIComponent(current.slug)}`,
    {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...patch, expectedId: current.id, expectedUpdatedAt: current.updated_at }),
    },
  );
  return confirmedClip(current, result);
}

export function GalleryEditor({ sharedMediaEnabled }: { sharedMediaEnabled: boolean }) {
  const router = useRouter();
  const [items, setItems] = useState<AdminGalleryItem[]>([]);
  const [{ items: savedItems, mediaRevision }, setSaved] = useState<SavedGallery>({ items: [], mediaRevision: 0 });
  const [view, setView] = useState<View>("gallery");
  const [filter, setFilter] = useState<Filter>("all");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [movingSlug, setMovingSlug] = useState("");
  const [dragging, setDragging] = useState("");
  const [dropTarget, setDropTarget] = useState("");
  const [feedback, setFeedback] = useState<Record<string, Feedback>>({});
  const [announcement, setAnnouncement] = useState("");
  const [authRequired, setAuthRequired] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const upload = useRef<UploadGuard>(null);
  const galleryDirty = useRef(false);
  const [uploadGuard, setUploadGuard] = useState({ busy: false, hasWork: false });
  const [mediaBusy, setMediaBusy] = useState(false);
  const operation = useRef(false);
  const focusAfterMove = useRef("");
  const galleryRequest = useRef({ generation: 0 });

  const savedBySlug = new Map(savedItems.map(item => [item.slug, item]));
  const statusOf = (item: AdminGalleryItem) => savedBySlug.get(item.slug)?.status ?? item.status;
  const isDirty = (item: AdminGalleryItem) => {
    const saved = savedBySlug.get(item.slug);
    return Boolean(feedback[item.slug]?.recovery || (saved && item !== saved && Object.keys(changes(item, saved)).length));
  };
  const hasUnsavedChanges = items.some(isDirty);
  const saving = Object.values(feedback).some(value => value.kind === "saving");
  const editorBusy = saving || Boolean(movingSlug) || uploadGuard.busy || loading;
  const busy = editorBusy || mediaBusy || signingOut;
  const reorderDisabled = hasUnsavedChanges || busy || loading || Boolean(loadError) || filter !== "all";

  useLayoutEffect(() => { galleryDirty.current = hasUnsavedChanges; }, [hasUnsavedChanges]);

  const handleSessionExpired = useCallback((retain = false) => {
    const policy = upload.current?.getPolicy();
    if (retain || galleryDirty.current || policy?.hasWork || policy?.busy) {
      setAuthRequired(true);
      return;
    }
    router.replace(expiredAdminPath);
  }, [router]);

  const loadGallery = useCallback(() => {
    const requestId = ++galleryRequest.current.generation;
    return requestGallery().then(nextItems => {
      if (requestId !== galleryRequest.current.generation) return;
      setAuthRequired(false);
      setLoadError("");
      setItems(nextItems);
      setSaved(current => savedGallery(current, nextItems));
    }).catch((error: unknown) => {
      if (requestId !== galleryRequest.current.generation) return;
      if (error instanceof AdminSessionExpiredError) handleSessionExpired();
      setLoadError(error instanceof Error ? error.message : "Could not load the gallery.");
    }).finally(() => {
      if (requestId === galleryRequest.current.generation) setLoading(false);
    });
  }, [handleSessionExpired]);

  useEffect(() => {
    const requests = galleryRequest.current;
    void loadGallery();
    return () => { requests.generation++; };
  }, [loadGallery]);
  useEffect(() => {
    if (!movingSlug && focusAfterMove.current) {
      document.querySelector<HTMLButtonElement>(`[data-gallery-slug="${CSS.escape(focusAfterMove.current)}"] .clip-grip`)?.focus();
      focusAfterMove.current = "";
    }
  }, [movingSlug]);

  useEffect(() => {
    function warnBeforeUnload(event: BeforeUnloadEvent) {
      const policy = upload.current?.getPolicy();
      if (!hasUnsavedChanges && !busy && !policy?.hasWork && !policy?.busy) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [hasUnsavedChanges, busy]);

  function changeView(nextView: View) {
    if (nextView === view || busy || operation.current || upload.current?.getPolicy().busy) return;
    setView(nextView);
  }

  function beginSignOut() {
    const guard = upload.current;
    const policy = guard?.getPolicy();
    if (!guard || busy || operation.current || policy?.busy) return false;
    const warnings = [
      hasUnsavedChanges ? "Your unsaved gallery edits will be discarded." : "",
      policy?.confirmationPending
        ? "The clip may already be queued. Signing out loses this page's confirmation state."
        : policy?.hasWork ? "Your selected source and unsaved upload details will be discarded." : "",
    ].filter(Boolean);
    if (warnings.length && !window.confirm([...warnings, "Sign out?"].join("\n\n"))) return false;
    guard.beginDeparture();
    setSigningOut(true);
    return true;
  }

  function releaseSignOut() {
    upload.current?.releaseDeparture();
    setSigningOut(false);
  }

  function updateItem(slug: string, field: EditableField | "status", value: string) {
    setItems(current => current.map(item => {
      if (item.slug !== slug) return item;
      if (field === "status") return value === "published" || value === "archived" ? { ...item, status: value } : item;
      return { ...item, [field]: value };
    }));
    setFeedback(current => {
      if (current[slug]?.recovery) return current;
      const next = { ...current };
      delete next[slug];
      return next;
    });
  }

  function invalidateMedia() {
    setSaved(current => ({ ...current, mediaRevision: current.mediaRevision + 1 }));
  }

  function discardMissing(item: AdminGalleryItem) {
    const keep = (row: AdminGalleryItem) => row.id !== item.id;
    setItems(current => current.filter(keep));
    setSaved(current => savedGallery(current, current.items.filter(keep)));
    setFeedback(current => {
      const next = { ...current };
      delete next[item.slug];
      return next;
    });
    setAnnouncement(`The original clip "${item.slug}" is gone. Its local edits were discarded.`);
  }

  async function resolveEdits(item: AdminGalleryItem, action: "save" | "discard") {
    if (operation.current || upload.current?.getPolicy().busy) return;
    const previous = savedBySlug.get(item.slug);
    if (!previous) return;
    const recovery = feedback[item.slug]?.recovery;
    if (recovery?.kind === "missing") {
      if (action === "discard") discardMissing(item);
      return;
    }
    const patch = changes(item, previous, recovery?.kind === "unconfirmed" ? recovery.patch : undefined);
    let attempted = false;
    operation.current = true;
    setFeedback(current => ({ ...current, [item.slug]: { kind: "saving", message: "Saving…", recovery } }));
    try {
      let saved = recovery ? await readClip(previous) : previous;
      if (!saved) {
        setAuthRequired(false);
        if (action === "discard") discardMissing(item);
        else setFeedback(current => ({ ...current, [item.slug]: {
          kind: "error", recovery: { kind: "missing" },
          message: "The original clip is gone. Copy any edits you need, then select Discard edits.",
        } }));
        return;
      }
      if (action === "save" && Object.keys(patch).length) {
        attempted = true;
        saved = await patchClip(saved, patch);
      }
      if (action === "save" || recovery) setAuthRequired(false);
      const replace = (row: AdminGalleryItem) => row.id === saved.id ? saved : row;
      setItems(current => current.map(replace));
      if (saved !== previous) {
        setSaved(current => savedGallery(current, current.items.map(replace), Boolean(recovery)));
      }
      const message = action === "discard" ? "Unsaved edits discarded." : attempted ? "Changes saved." : "Latest clip loaded.";
      setFeedback(current => ({ ...current, [item.slug]: { kind: "success", message } }));
    } catch (error) {
      if (error instanceof AdminSessionExpiredError) handleSessionExpired(true);
      const refused = error instanceof AdminSessionExpiredError || (error instanceof AdminRequestError && error.status < 500);
      let pending: Recovery | undefined = recovery;
      if (attempted && !refused) pending = { kind: "unconfirmed", patch };
      if (attempted && error instanceof AdminRequestError && error.status === 412) pending ??= { kind: "conflict" };
      if (attempted && pending) invalidateMedia();
      let message = `${error instanceof Error ? error.message : "Could not save."} Your edits are still here; try Save changes again.`;
      if (pending) {
        const warning = pending.kind === "conflict" ? "The clip changed." : "Save unconfirmed. Discard edits won’t cancel a save in progress.";
        message = `${warning} Your edits are still here. Select Save changes to apply them to the latest clip, or Discard edits to reload it.`;
      }
      setFeedback(current => ({
        ...current, [item.slug]: { kind: "error", message, recovery: pending },
      }));
    } finally {
      operation.current = false;
    }
  }

  async function moveItem(slug: string, target: number) {
    if (reorderDisabled || operation.current) return;
    operation.current = true;
    focusAfterMove.current = document.activeElement?.closest("article")?.getAttribute("data-gallery-slug") === slug ? slug : "";
    setDragging("");
    setDropTarget("");
    setMovingSlug(slug);
    setAnnouncement("Saving gallery order…");
    try {
      await moveToPosition(items, slug, target, async (itemSlug, direction) => {
        const reordered = await requestGallery("/api/admin/gallery/reorder", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: itemSlug, direction }),
        });
        setItems(reordered);
        setSaved(current => savedGallery(current, reordered));
        return reordered;
      });
      setAnnouncement(`${slug} moved to position ${target + 1}. Order saved.`);
    } catch (error) {
      if (error instanceof AdminSessionExpiredError) {
        handleSessionExpired();
        setAnnouncement("");
        return;
      }
      setAnnouncement("");
      await loadGallery();
      setLoadError(`${error instanceof Error ? error.message : "Could not move clip."} Some moves may have saved. Refresh the gallery to confirm its current order.`);
    } finally {
      operation.current = false;
      setMovingSlug("");
    }
  }

  async function refreshAfterUpload(signal: AbortSignal) {
    if (galleryDirty.current) {
      setAnnouncement("Source confirmed. Your gallery edits are preserved. Save or discard them, then refresh to see the new clip.");
      return;
    }
    const nextItems = await requestGallery("/api/admin/gallery", { signal });
    signal.throwIfAborted();
    if (galleryDirty.current) return;
    setAuthRequired(false);
    setItems(nextItems);
    setSaved(current => savedGallery(current, nextItems));
    setLoadError("");
  }

  return (
    <Workspace
      title="bur1alrites / CMS"
      account={<AdminHeader busy={busy} beginSignOut={beginSignOut} releaseSignOut={releaseSignOut} />}
      navigation={<>
        <button aria-current={view === "gallery" ? "page" : undefined} disabled={busy} onClick={() => changeView("gallery")}>Gallery</button>
        <button aria-current={view === "upload" ? "page" : undefined} disabled={busy} onClick={() => changeView("upload")}>Add clip{uploadGuard.hasWork ? " · In progress" : ""}</button>
        <button aria-current={view === "media" ? "page" : undefined} disabled={busy} onClick={() => changeView("media")}>Media</button>
      </>}
    >
      <main className="cms-body" inert={signingOut}>
        {authRequired ? <Notice>Your session ended. Your local work is still here. <a href={expiredAdminPath} target="_blank" rel="noopener noreferrer" className="clip-link">Sign in again (new tab)</a>, then return to this tab.</Notice> : null}
        <section hidden={view !== "gallery"} aria-labelledby="gallery-heading">
          <div className="cms-section-header">
            <h1 id="gallery-heading" className="sr-only">Gallery</h1>
            <p className="cms-note">Edits go live when saved. Reordering saves immediately.</p>
          </div>
          <div className="cms-toolbar" role="group" aria-label="Filter clips by status">
            {filters.map(value => <Action key={value} aria-pressed={filter === value} disabled={busy} onClick={() => setFilter(value)}>
              {value === "all" ? "All clips" : value} · {value === "all" ? items.length : items.filter(item => statusOf(item) === value).length}
            </Action>)}
          </div>
          <details className="clip-help">
            <summary>Ordering, visibility & posters</summary>
            <div className="cms-stack cms-note">
              <p id="ordering-help">In All clips, drag Move onto another clip or use Up and Down. With Move focused, press Alt + Up or Down.</p>
              <p>Archiving hides the clip and disables its room link. Anyone with a media file URL can still use it.</p>
              <p>Previews use the playback stream. Posters are generated automatically and can’t be replaced.</p>
            </div>
          </details>
          {hasUnsavedChanges ? <Notice>Save or discard edits before reordering or refreshing.</Notice> : null}
          {filter !== "all" && items.some(item => statusOf(item) === filter) ? <p className="cms-note">Select All clips to reorder.</p> : null}
          {loading ? <Notice>Loading gallery…</Notice> : null}
          {loadError ? <Notice error>{loadError}</Notice> : null}
          <div className="cms-row">
            <p role="status" className="cms-note">{announcement}</p>
            <button className="cms-link" type="button" disabled={busy || hasUnsavedChanges || loading} onClick={() => {
              setLoading(true);
              setLoadError("");
              void loadGallery();
            }}>{loading ? "Refreshing…" : "Refresh gallery"}</button>
          </div>
          {!loading && !loadError && !items.some(item => filter === "all" || statusOf(item) === filter) ? (
            <Notice>{items.length ? `No ${filter} clips. Choose All clips to return to the full gallery.` : "No clips yet. Add a MOV or MP4 source to prepare your first gallery clip."}</Notice>
          ) : null}
          <div className="clip-grid" aria-label="Gallery clips" aria-busy={Boolean(movingSlug)}>
            {items.map((item, index) => filter === "all" || statusOf(item) === filter ? (
              <GalleryItemEditor
                key={item.id} item={item} savedStatus={statusOf(item)}
                position={index} total={items.length}
                dirty={isDirty(item)} missing={feedback[item.slug]?.recovery?.kind === "missing"}
                feedback={feedback[item.slug]} busy={busy}
                previewVisible={view === "gallery"}
                reorderDisabled={reorderDisabled} dragging={dragging === item.slug} dropTarget={dropTarget === item.slug}
                onDragStart={() => setDragging(item.slug)}
                onDragEnd={() => { setDragging(""); setDropTarget(""); }}
                onDragOver={() => { if (dragging && dragging !== item.slug && !reorderDisabled) setDropTarget(item.slug); }}
                onDrop={() => { if (dragging && dragging !== item.slug) void moveItem(dragging, index); }}
                onChange={(field, value) => updateItem(item.slug, field, value)}
                onSave={() => void resolveEdits(item, "save")}
                onReset={() => void resolveEdits(item, "discard")}
                onMove={direction => void moveItem(item.slug, index + (direction === "up" ? -1 : 1))}
              />
            ) : null)}
          </div>
        </section>
        <div hidden={view !== "upload"} inert={view !== "upload"}>
          <UploadForm ref={upload} visible={view === "upload"} onFinalizing={invalidateMedia} onUploaded={refreshAfterUpload} onViewGallery={() => changeView("gallery")} onGuardChange={setUploadGuard} />
        </div>
        <MediaPanel visible={view === "media"} revision={mediaRevision}
          removalBlocked={editorBusy || hasUnsavedChanges || uploadGuard.hasWork}
          onBusyChange={setMediaBusy} onSessionExpired={handleSessionExpired} sharedMediaEnabled={sharedMediaEnabled} />
      </main>
    </Workspace>
  );
}
