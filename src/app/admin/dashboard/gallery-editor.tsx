"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { AdminGalleryItem, GalleryStatus } from "@/lib/gallery";
import { Action, Notice, Workspace } from "@/lib/shared-cms/react";

import { AdminSessionExpiredError, expiredAdminPath, requestAdminJson } from "./admin-api";
import { AdminHeader } from "./admin-header";
import { GalleryItemEditor, type EditableField } from "./gallery-item-editor";
import { moveToPosition } from "./gallery-workflow";
import { MediaPanel } from "./media-panel";
import { UploadForm, type UploadGuard } from "./upload-form";

type Feedback = { kind: "saving" | "success" | "error"; message: string };
type View = "gallery" | "upload" | "media";
type Filter = "all" | GalleryStatus;
const editableFields = ["title", "client", "type", "year"] as const;
const filters: Filter[] = ["all", "published", "archived", "processing", "failed"];

function isDirty(item: AdminGalleryItem, saved: AdminGalleryItem | undefined) {
  return Boolean(saved && (editableFields.some(field => item[field] !== saved[field]) || item.status !== saved.status));
}

export function GalleryEditor({ sharedMediaEnabled }: { sharedMediaEnabled: boolean }) {
  const router = useRouter();
  const [items, setItems] = useState<AdminGalleryItem[]>([]);
  const [savedItems, setSavedItems] = useState<AdminGalleryItem[]>([]);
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
  const hasUnsavedChanges = items.some(item => isDirty(item, savedBySlug.get(item.slug)));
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

  const loadGallery = useCallback(async () => {
    const requestId = ++galleryRequest.current.generation;
    setLoading(true);
    setLoadError("");
    try {
      const { items: nextItems } = await requestAdminJson<{ items: AdminGalleryItem[] }>("/api/admin/gallery");
      if (requestId !== galleryRequest.current.generation) return;
      setAuthRequired(false);
      setItems(nextItems);
      setSavedItems(nextItems);
    } catch (error) {
      if (requestId !== galleryRequest.current.generation) return;
      if (error instanceof AdminSessionExpiredError) handleSessionExpired();
      setLoadError(error instanceof Error ? error.message : "Could not load the gallery.");
    } finally {
      if (requestId === galleryRequest.current.generation) setLoading(false);
    }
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
    // Keep edits and UploadForm mounted: section navigation must not discard work.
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
      const next = { ...current };
      delete next[slug];
      return next;
    });
  }

  async function saveItem(item: AdminGalleryItem) {
    if (operation.current || upload.current?.getPolicy().busy) return;
    operation.current = true;
    setFeedback(current => ({ ...current, [item.slug]: { kind: "saving", message: "Saving…" } }));
    try {
      const body = {
        title: item.title, client: item.client, type: item.type, year: item.year,
        ...(item.status === "published" || item.status === "archived" ? { status: item.status } : {}),
      };
      const { item: saved } = await requestAdminJson<{ item: AdminGalleryItem }>(
        `/api/admin/gallery/${encodeURIComponent(item.slug)}`,
        { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      );
      setAuthRequired(false);
      setItems(current => current.map(value => value.slug === saved.slug ? saved : value));
      setSavedItems(current => current.map(value => value.slug === saved.slug ? saved : value));
      setFeedback(current => ({ ...current, [item.slug]: { kind: "success", message: "Changes saved." } }));
    } catch (error) {
      if (error instanceof AdminSessionExpiredError) handleSessionExpired(true);
      setFeedback(current => ({
        ...current, [item.slug]: { kind: "error", message: `${error instanceof Error ? error.message : "Could not save."} Your edits are still here; try Save changes again.` },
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
        const { items: reordered } = await requestAdminJson<{ items: AdminGalleryItem[] }>("/api/admin/gallery/reorder", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: itemSlug, direction }),
        });
        setItems(reordered);
        setSavedItems(reordered);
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
      // A drop can involve multiple adjacent moves. Never pretend it rolled back.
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
    const { items: nextItems } = await requestAdminJson<{ items: AdminGalleryItem[] }>("/api/admin/gallery", { signal });
    signal.throwIfAborted();
    if (galleryDirty.current) return;
    setAuthRequired(false);
    setItems(nextItems);
    setSavedItems(nextItems);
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
        {authRequired ? <Notice>Your session ended. <a href={expiredAdminPath} target="_blank" rel="noopener noreferrer" className="clip-link">Sign in in another tab</a>, then return here and retry. Your local work is still here.</Notice> : null}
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
              <p>Archiving hides a clip from the gallery. Direct links stay public and the original is kept.</p>
              <p>Previews use the playback stream. Posters are generated automatically and can’t be replaced.</p>
            </div>
          </details>
          {hasUnsavedChanges ? <Notice>Save edits before reordering or refreshing.</Notice> : null}
          {filter !== "all" && items.some(item => statusOf(item) === filter) ? <p className="cms-note">Select All clips to reorder.</p> : null}
          {loading ? <Notice>Loading gallery…</Notice> : null}
          {loadError ? <Notice error>{loadError} <Action disabled={busy || hasUnsavedChanges || loading} onClick={() => void loadGallery()}>Retry gallery</Action></Notice> : null}
          <div className="cms-row">
            <p role="status" className="cms-note">{announcement}</p>
            <button className="cms-link" type="button" disabled={busy || hasUnsavedChanges || loading} onClick={() => void loadGallery()}>{loading ? "Refreshing…" : "Refresh gallery"}</button>
          </div>
          {!loading && !loadError && !items.some(item => filter === "all" || statusOf(item) === filter) ? (
            <Notice>{items.length ? `No ${filter} clips. Choose All clips to return to the full gallery.` : "No clips yet. Add a MOV or MP4 source to prepare your first gallery clip."}</Notice>
          ) : null}
          <div className="clip-grid" aria-label="Gallery clips" aria-busy={Boolean(movingSlug)}>
            {items.map((item, index) => filter === "all" || statusOf(item) === filter ? (
              <GalleryItemEditor
                key={item.slug} item={item} savedStatus={statusOf(item)}
                position={index} total={items.length}
                dirty={isDirty(item, savedBySlug.get(item.slug))}
                feedback={feedback[item.slug]} busy={busy}
                previewVisible={view === "gallery"}
                reorderDisabled={reorderDisabled} dragging={dragging === item.slug} dropTarget={dropTarget === item.slug}
                onDragStart={() => setDragging(item.slug)}
                onDragEnd={() => { setDragging(""); setDropTarget(""); }}
                onDragOver={() => { if (dragging && dragging !== item.slug && !reorderDisabled) setDropTarget(item.slug); }}
                onDrop={() => { if (dragging && dragging !== item.slug) void moveItem(dragging, index); }}
                onChange={(field, value) => updateItem(item.slug, field, value)}
                onSave={() => void saveItem(item)}
                onReset={() => {
                  const saved = savedBySlug.get(item.slug);
                  if (saved) setItems(current => current.map(value => value.slug === item.slug ? saved : value));
                  setFeedback(current => ({ ...current, [item.slug]: { kind: "success", message: "Unsaved edits discarded." } }));
                }}
                onMove={direction => void moveItem(item.slug, index + (direction === "up" ? -1 : 1))}
              />
            ) : null)}
          </div>
        </section>
        <div hidden={view !== "upload"} inert={view !== "upload"}>
          <UploadForm ref={upload} visible={view === "upload"} onUploaded={refreshAfterUpload} onViewGallery={() => changeView("gallery")} onGuardChange={setUploadGuard} />
        </div>
        <MediaPanel visible={view === "media"} removalBlocked={editorBusy || hasUnsavedChanges || uploadGuard.hasWork} onBusyChange={setMediaBusy} onSessionExpired={handleSessionExpired} sharedMediaEnabled={sharedMediaEnabled} />
      </main>
    </Workspace>
  );
}
