"use client";

import { type ChangeEvent, type FormEvent, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { abortableDelay, UploadPartError, uploadMultipart } from "@/lib/r2/multipart-upload";
import { Action, Field, Notice, Transfer } from "@/lib/shared-cms/react";
import type { Stage } from "@/lib/shared-cms/core";
import { AdminRequestError, AdminSessionExpiredError, expiredAdminPath, requestAdminJson } from "./admin-api";
import { sourceFileError } from "./gallery-workflow";

type VideoMetadata = { width: number; height: number; duration: number };
type UploadState = "idle" | "reading" | "preparing" | "uploading" | "confirming" | "success" | "error";
type PreparedUpload = Parameters<typeof uploadMultipart>[1] & { slug: string };
type Confirmation = { kind: "retry"; upload: PreparedUpload } | { kind: "invalid" };
type UploadPolicy = { busy: boolean; hasWork: boolean };
export type UploadGuard = {
  getPolicy: () => UploadPolicy & { confirmationPending: boolean };
  beginDeparture: () => void;
  releaseDeparture: () => void;
};

type UploadLifetime = {
  operation: AbortController | null;
  metadataRead: AbortController | null;
  previewUrl: string;
  departing: boolean;
  hasWork: boolean;
  confirmation: Confirmation | null;
};
const busyStates: UploadState[] = ["reading", "preparing", "uploading", "confirming"];
const refreshingLabel = "Refreshing gallery…";

function slugify(value: string) {
  return value.toLowerCase().replace(/\.[^.]+$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function preparedUpload(value: unknown, size: number, slug: string): PreparedUpload {
  if (value && typeof value === "object"
    && "session" in value && typeof value.session === "string" && value.session
    && "partSize" in value && typeof value.partSize === "number" && Number.isSafeInteger(value.partSize) && value.partSize > 0
    && "partCount" in value && value.partCount === Math.ceil(size / value.partSize)) {
    return { session: value.session, partSize: value.partSize, partCount: value.partCount, slug };
  }
  throw new Error("The server did not return a complete upload session.");
}

function transferFailure(error: unknown, removed: boolean) {
  if (!removed) return "Cleanup could not be confirmed. Ask a site administrator to check this upload before sending the video again.";
  const detail = error instanceof UploadPartError || error instanceof AdminSessionExpiredError ? error.message : "The upload failed.";
  const message = `${detail} The unfinished upload was removed.`;
  if (error instanceof AdminSessionExpiredError) return `${message} Sign in again before retrying.`;
  const reason = error instanceof UploadPartError ? error.reason : error instanceof AdminRequestError ? error.status : undefined;
  if (reason === "missing-etag") return `${message} Ask a site administrator to check the storage ETag header.`;
  if (reason === "interrupted") return `${message} Check your connection and select Upload source again.`;
  if (reason === 408 || reason === 429 || (reason && reason >= 500)) {
    return `${message} Select Upload source again in a few minutes.`;
  }
  return `${message} Ask a site administrator to check the upload.`;
}

function matchesReceipt(receipt: unknown, slug: string) {
  if (!receipt || typeof receipt !== "object" || !("item" in receipt)) return false;
  const item = receipt.item;
  return Boolean(item && typeof item === "object" && "slug" in item && item.slug === slug);
}

export function UploadForm({ onFinalizing, onUploaded, onViewGallery, onGuardChange, visible, ref }: {
  onFinalizing: () => void;
  onUploaded: (signal: AbortSignal) => Promise<void>;
  onViewGallery: () => void;
  onGuardChange: (guard: UploadPolicy) => void;
  visible: boolean;
  ref: Ref<UploadGuard>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const lifetime = useRef<UploadLifetime>({ operation: null, metadataRead: null, previewUrl: "", departing: false, hasWork: false, confirmation: null });
  const selectedFile = useRef<File | null>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [metadata, setMetadata] = useState<VideoMetadata | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [state, setState] = useState<UploadState>("idle");
  const [touched, setTouched] = useState(false);
  const [message, setMessage] = useState("");
  const [percent, setPercent] = useState<number>();
  const [transferName, setTransferName] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [departing, setDeparting] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const busy = busyStates.includes(state) || refreshing || departing;
  const hasWork = touched || Boolean(confirmation);

  useLayoutEffect(() => {
    onGuardChange({ busy, hasWork });
  }, [busy, hasWork, onGuardChange]);

  useLayoutEffect(() => {
    const owner = lifetime.current;
    return () => {
      owner.operation?.abort();
      owner.metadataRead?.abort();
      if (owner.previewUrl) URL.revokeObjectURL(owner.previewUrl);
      owner.operation = null;
      owner.metadataRead = null;
      owner.previewUrl = "";
    };
  }, []);

  useImperativeHandle(ref, () => ({
    getPolicy: () => ({
      busy: Boolean(lifetime.current.operation || lifetime.current.metadataRead || lifetime.current.departing),
      hasWork: lifetime.current.hasWork,
      confirmationPending: Boolean(lifetime.current.confirmation),
    }),
    beginDeparture: () => { lifetime.current.departing = true; setDeparting(true); },
    releaseDeparture: () => { lifetime.current.departing = false; setDeparting(false); },
  }));

  useEffect(() => {
    if (!visible) preview.current?.pause();
  }, [visible]);

  function setDraft(value: boolean) {
    lifetime.current.hasWork = value;
    setTouched(value);
  }

  function trackDraft(event: ChangeEvent<HTMLFormElement>) {
    if (lifetime.current.departing || lifetime.current.confirmation) return;
    setDraft(Array.from(event.currentTarget.elements).some(input =>
      input instanceof HTMLInputElement && (input.type === "file" ? Boolean(input.files?.length) : input.value !== input.defaultValue)
    ));
  }

  function changeConfirmation(next: Confirmation | null) {
    lifetime.current.confirmation = next;
    setConfirmation(next);
  }

  function changePreview(url: string) {
    if (lifetime.current.previewUrl) URL.revokeObjectURL(lifetime.current.previewUrl);
    lifetime.current.previewUrl = url;
    setPreviewUrl(url);
  }

  async function readVideoMetadata(event: ChangeEvent<HTMLInputElement>) {
    const owner = lifetime.current;
    if (owner.operation || owner.departing || owner.confirmation) return;
    owner.metadataRead?.abort();
    owner.metadataRead = null;
    const nextFile = event.target.files?.[0] ?? null;
    selectedFile.current = nextFile;
    setFile(nextFile);
    setMetadata(null);
    changePreview("");
    setAuthRequired(false);
    setMessage("");
    setPercent(undefined);
    setTransferName(nextFile?.name ?? "");
    if (!nextFile) { setState("idle"); return; }
    const validation = sourceFileError(nextFile);
    if (validation) { setState("error"); setMessage(validation); return; }
    setState("reading");
    const slugInput = formRef.current?.elements.namedItem("slug");
    if (slugInput instanceof HTMLInputElement && !slugInput.value) slugInput.value = slugify(nextFile.name);
    const titleInput = formRef.current?.elements.namedItem("title");
    if (titleInput instanceof HTMLInputElement && !titleInput.value) titleInput.value = nextFile.name.replace(/\.[^.]+$/, "");

    const objectUrl = URL.createObjectURL(nextFile);
    const video = document.createElement("video");
    video.preload = "metadata";
    const controller = new AbortController();
    owner.metadataRead = controller;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const dimensions = await new Promise<VideoMetadata>((resolve, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
        timeout = setTimeout(() => reject(new Error("The browser could not read this source in time. Try choosing it again, or use a browser that supports its codec.")), 15_000);
        video.onloadedmetadata = () => resolve({ width: video.videoWidth, height: video.videoHeight, duration: video.duration });
        video.onerror = () => reject(new Error("This browser cannot read the source video. Try a supported MOV/MP4 codec; keep your original master."));
        video.src = objectUrl;
      });
      controller.signal.throwIfAborted();
      if (!dimensions.width || !dimensions.height) throw new Error("Video dimensions are unavailable. Choose a readable MOV or MP4 source.");
      setMetadata(dimensions);
      changePreview(URL.createObjectURL(nextFile));
      setState("idle");
    } catch (error) {
      if (controller.signal.aborted) return;
      setState("error");
      setMessage(error instanceof Error ? error.message : "Could not read this video.");
    } finally {
      if (owner.metadataRead === controller) owner.metadataRead = null;
      clearTimeout(timeout);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(objectUrl);
    }
  }

  function clearDraft() {
    formRef.current?.reset();
    selectedFile.current = null;
    setFile(null);
    changeConfirmation(null);
    setMetadata(null);
    changePreview("");
    setDraft(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const owner = lifetime.current;
    const confirmation = owner.confirmation;
    if (!visible || owner.operation || owner.metadataRead || owner.departing || confirmation?.kind === "invalid" || state === "success") return;
    const input = event.currentTarget.elements.namedItem("file");
    const source = input instanceof HTMLInputElement ? input.files?.[0] : undefined;
    if (!metadata || !source || source !== selectedFile.current) {
      setState("error");
      setMessage("Choose a source video whose dimensions can be read.");
      return;
    }
    const operation = new AbortController();
    owner.operation = operation;
    const { signal } = operation;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const details = {
      slug: String(formData.get("slug") ?? ""),
      title: String(formData.get("title") ?? ""),
      client: String(formData.get("client") ?? ""),
      type: String(formData.get("type") ?? ""),
      year: String(formData.get("year") ?? ""),
      width: metadata.width, height: metadata.height,
    };
    let prepared = confirmation?.upload;
    let finalizing = Boolean(prepared);
    setState(prepared ? "confirming" : "preparing");
    setAuthRequired(false);
    setPercent(undefined);
    setMessage(prepared ? "Retrying confirmation without sending the video again…" : "Preparing your upload…");

    try {
      if (!prepared) {
        const response = await requestAdminJson<unknown>("/api/admin/upload", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...details, fileName: source.name, fileSize: source.size }),
          signal,
        });
        signal.throwIfAborted();
        const slug = details.slug.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        prepared = preparedUpload(response, source.size, slug);
        setState("uploading");
        setMessage("Uploading the original. Keep this tab open.");
        await uploadMultipart(source, prepared, requestAdminJson, setPercent, signal);
        signal.throwIfAborted();
        changeConfirmation({ kind: "retry", upload: prepared });
      }
      setState("confirming");
      setPercent(undefined);
      setMessage("Checking the video and adding it to the gallery…");
      finalizing = true;
      let confirmationSent = false;
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        try {
          const receipt = await requestAdminJson<unknown>("/api/admin/upload", {
            method: "PUT", headers: { "content-type": "application/json" },
            body: JSON.stringify({ session: prepared.session }),
          }, () => {
            signal.throwIfAborted();
            if (!confirmationSent) onFinalizing();
            confirmationSent = true;
          });
          signal.throwIfAborted();
          if (!matchesReceipt(receipt, prepared.slug)) throw new Error("The response did not confirm this clip.");
          break;
        } catch (error) {
          signal.throwIfAborted();
          if (attempt >= 2 || error instanceof AdminSessionExpiredError
            || error instanceof AdminRequestError && error.status >= 400 && error.status < 500) throw error;
          await abortableDelay(2000, signal);
        }
      }
      clearDraft();
      setRefreshing(true);
      setState("success");
      setMessage("Upload confirmed. The clip will publish after processing. Refresh the gallery to check progress.");
    } catch (error) {
      if (signal.aborted) return;
      let failure = error instanceof Error ? error.message : "Upload failed.";
      if (prepared && !finalizing) {
        let removed = false;
        try {
          const result = await requestAdminJson<{ aborted?: boolean } | null>("/api/admin/upload", {
            method: "DELETE", headers: { "content-type": "application/json" },
            body: JSON.stringify({ session: prepared.session }), signal,
          });
          removed = result?.aborted === true;
        } catch (cleanupError) {
          if (!signal.aborted && cleanupError instanceof AdminSessionExpiredError) setAuthRequired(true);
        }
        failure = transferFailure(error, removed);
      }
      if (signal.aborted) return;
      if (error instanceof AdminSessionExpiredError) setAuthRequired(true);
      if (finalizing && error instanceof AdminRequestError && (error.status === 400 || error.status === 409)) {
        changeConfirmation({ kind: "invalid" });
      }
      setState("error");
      setMessage(failure);
      owner.operation = null;
      return;
    }
    try {
      await onUploaded(signal);
    } catch (error) {
      if (!signal.aborted) {
        setAuthRequired(error instanceof AdminSessionExpiredError);
        setMessage("Source confirmed, but the gallery could not be refreshed. Select Refresh gallery. Don’t upload the video again.");
      }
    } finally {
      if (!signal.aborted) setRefreshing(false);
      if (owner.operation === operation) owner.operation = null;
    }
  }

  const stage: Stage = state === "error" ? confirmation ? "uncertain" : "failed"
    : state === "success" ? "processing" : state === "confirming" ? "confirming"
    : state === "uploading" ? "uploading" : state === "idle" ? "ready" : "preparing";

  return (
    <section aria-labelledby="upload-heading">
      <div className="cms-section-header">
        <h1 id="upload-heading" className="sr-only">Add clip</h1>
        <p className="cms-note">MOV or MP4, up to 5 GiB. The original is kept.</p>
      </div>
      <Notice>Keep this tab open until confirmation. Reloading or signing out prevents retries. The clip publishes automatically after processing.</Notice>
      <form ref={formRef} onSubmit={submit} onChange={trackDraft} className="clip-upload" aria-busy={busy}>
        <fieldset disabled={busy || Boolean(confirmation)}>
          <legend>Source video</legend>
          <label className="cms-drop clip-picker" htmlFor="clip-file">
            <strong>Choose the original MOV or MP4</strong>
            <span className="cms-note">Check the edit, sound and orientation before uploading.</span>
            <input id="clip-file" required name="file" type="file" accept="video/quicktime,video/mp4,.mov,.mp4" onChange={readVideoMetadata} />
          </label>
          {file ? <p className="cms-note clip-file-details">{file.name} · {(file.size / 1024 ** 2).toFixed(1)} MiB{metadata ? ` · ${metadata.width} × ${metadata.height}${Number.isFinite(metadata.duration) ? ` · ${Math.round(metadata.duration)} seconds` : ""}` : ""}</p> : null}
          {previewUrl ? <div className="cms-stack">
            <video ref={preview} className="clip-local-preview" src={previewUrl} controls playsInline preload="metadata" aria-label="Selected source preview" />
            <p className="cms-note">Local preview. The poster is generated automatically.</p>
          </div> : null}
        </fieldset>
        <fieldset className="clip-upload-details" disabled={busy || Boolean(confirmation)}>
          <legend>Gallery details</legend>
          {[
            ["slug", "Direct-link slug", "clip-name"],
            ["title", "Title", "Untitled"],
            ["client", "Client", "bur1alrites"],
            ["type", "Type", "clip"],
            ["year", "Year", String(new Date().getFullYear())],
          ].map(([name, label, placeholder]) => <Field key={name} label={label} hint={name === "slug" ? "Use lowercase letters and numbers, with single hyphens between words. Example: summer-film-2." : undefined}>
            <input id={`clip-${name}`} required name={name} placeholder={placeholder} pattern={name === "slug" ? "[a-z0-9]+(-[a-z0-9]+)*" : undefined} defaultValue={name === "type" || name === "year" ? placeholder : undefined} />
          </Field>)}
        </fieldset>
        <div className="clip-transfer">
          {transferName ? <Transfer name={transferName} stage={stage} percent={state === "uploading" ? percent : undefined} detail={state === "error" && !confirmation ? undefined : message || (metadata ? "Complete the gallery details, then upload." : "Checking video dimensions…")} /> : null}
          {state === "error" ? <Notice error>{confirmation?.kind === "invalid"
            ? "You can’t retry this upload. Ask a site administrator to check the clip before uploading again."
            : confirmation ? "Select Retry confirmation. This won’t send the video again." : message}</Notice> : null}
          {authRequired ? <Notice><a href={expiredAdminPath} target="_blank" rel="noopener noreferrer" className="clip-link">Sign in again (new tab)</a>, then return to this tab.</Notice> : null}
          <div className="cms-actions">
            <Action
              type="submit"
              tone="primary"
              disabled={busy || !metadata || state === "success" || confirmation?.kind === "invalid"}
              loading={busy}
              loadingLabel={refreshing ? refreshingLabel : state === "confirming" ? "Confirming…" : state === "reading" ? "Reading source…" : "Uploading…"}
            >
              <span className="clip-upload-action-label">
                <span>{confirmation ? "Retry confirmation" : "Upload source"}</span>
                <span className="clip-upload-action-reserve" aria-hidden="true">{refreshingLabel}</span>
              </span>
            </Action>
            {hasWork && !busy && confirmation?.kind !== "retry" ? <Action type="button" onClick={() => {
              if (!window.confirm("Clear the selected video and upload details from this tab? Files already sent will stay on the server.")) return;
              clearDraft();
              setTransferName("");
              setMessage("");
              setAuthRequired(false);
              setState("idle");
            }}>Discard draft</Action> : null}
            {state === "success" ? <Action disabled={refreshing} onClick={onViewGallery}>Open gallery</Action> : null}
          </div>
        </div>
      </form>
    </section>
  );
}
