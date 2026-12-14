"use client";

import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import type { AdminGalleryItem, GalleryStatus } from "@/lib/gallery";
import { Action, Field, Notice, Select } from "@/lib/shared-cms/react";
import { AdminVideoPreview } from "./admin-video-preview";

export type EditableField = "title" | "client" | "type" | "year";
type Feedback = { kind: "saving" | "success" | "error"; message: string } | undefined;
const fields: Array<{ key: EditableField; label: string }> = [
  { key: "title", label: "Title" }, { key: "client", label: "Client" },
  { key: "type", label: "Type" }, { key: "year", label: "Year" },
];

export function GalleryItemEditor({
  item, savedStatus, position, total, dirty, feedback, busy, reorderDisabled, previewVisible,
  dragging, dropTarget, onDragStart, onDragEnd, onDragOver, onDrop, onChange, onSave, onReset, onMove,
}: {
  item: AdminGalleryItem;
  savedStatus: GalleryStatus;
  position: number;
  total: number;
  dirty: boolean;
  feedback: Feedback;
  busy: boolean;
  reorderDisabled: boolean;
  previewVisible: boolean;
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: () => void;
  onDrop: () => void;
  onChange: (field: EditableField | "status", value: string) => void;
  onSave: () => void;
  onReset: () => void;
  onMove: (direction: "up" | "down") => void;
}) {
  const valid = fields.every(({ key }) => item[key].trim());
  const visibilityEditable = savedStatus === "published" || savedStatus === "archived";
  return (
    <article
      className="clip-entry" aria-label={`${position + 1}. ${item.title}`}
      data-gallery-slug={item.slug}
      data-drop={dropTarget} data-dragging={dragging}
      onDragOver={event => {
        if (!reorderDisabled && event.dataTransfer.types.includes("application/x-gallery-clip")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          onDragOver();
        }
      }}
      onDrop={event => { event.preventDefault(); if (!reorderDisabled) onDrop(); }}
    >
      <div className="cms-row">
        <h2 className="clip-heading">{position + 1}. {item.title}</h2>
        <span className="clip-state" data-state={savedStatus}>{savedStatus}</span>
      </div>
      <p className="cms-note">Slug: {item.slug}</p>
      {previewVisible ? <AdminVideoPreview item={{ ...item, status: savedStatus }} /> : null}
      {!visibilityEditable ? <p className="cms-note clip-poster-note">Preview available after processing.</p> : null}
      {visibilityEditable ? <a className="clip-link" href={`/?video=${encodeURIComponent(item.slug)}`} target="_blank" rel="noopener noreferrer">Open {savedStatus === "archived" ? "archived " : ""}clip’s public direct link</a> : null}
      {item.processing_error ? <Notice error>Processing failed: {item.processing_error}. Keep the original and ask for help before uploading again. Don’t reuse this slug.</Notice> : null}
      <form className="cms-stack" onSubmit={event => { event.preventDefault(); if (dirty && valid && !busy) onSave(); }}>
        <div className="clip-fields">
          {fields.map(({ key, label }) => <Field key={key} label={label}>
            <input required disabled={busy} value={item[key]} onChange={event => onChange(key, event.target.value)} />
          </Field>)}
          <Field label="Visibility" hint={visibilityEditable ? "Archived clips stay public by direct link." : "Refresh the gallery to check progress."}>
            {visibilityEditable ? binding => <Select {...binding} disabled={busy} value={item.status} onChange={event => onChange("status", event.target.value)}>
              <option value="published">Published — in gallery</option>
              <option value="archived">Archived — direct link only</option>
            </Select> : <input disabled readOnly value={savedStatus === "processing" ? "Preparing playback" : "Processing failed"} />}
          </Field>
        </div>
        <div className="cms-actions">
          <Action type="submit" tone="primary" disabled={!dirty || !valid || busy} loading={feedback?.kind === "saving"} loadingLabel="Saving…">Save changes</Action>
          {dirty ? <Action disabled={busy} onClick={onReset}>Discard edits</Action> : null}
          {dirty ? <span className="cms-note">Unsaved</span> : null}
        </div>
      </form>
      {feedback ? <Notice error={feedback.kind === "error"}>{feedback.message}</Notice> : null}
      <div className="cms-actions" aria-label={`Order ${item.slug}`}>
        <Action
          className="clip-grip" aria-label={`Drag ${item.slug} to reorder; Alt and arrow keys also move`}
          aria-describedby="ordering-help" disabled={reorderDisabled} draggable={!reorderDisabled}
          onDragStart={event => {
            event.dataTransfer.setData("application/x-gallery-clip", item.slug);
            event.dataTransfer.effectAllowed = "move";
            onDragStart();
          }}
          onDragEnd={onDragEnd}
          onKeyDown={event => {
            if (!event.altKey || reorderDisabled) return;
            if (event.key === "ArrowUp" && position > 0) { event.preventDefault(); onMove("up"); }
            if (event.key === "ArrowDown" && position < total - 1) { event.preventDefault(); onMove("down"); }
          }}
        ><GripVertical aria-hidden="true" size={16} />Move</Action>
        <Action aria-label={`Move ${item.slug} up`} disabled={position === 0 || reorderDisabled} onClick={() => onMove("up")}><ArrowUp aria-hidden="true" size={16} />Up</Action>
        <Action aria-label={`Move ${item.slug} down`} disabled={position === total - 1 || reorderDisabled} onClick={() => onMove("down")}><ArrowDown aria-hidden="true" size={16} />Down</Action>
      </div>
    </article>
  );
}
