"use client";

import { useRouter } from "next/navigation";
import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { uploadMultipart } from "@/lib/r2/multipart-upload";
import { Action, Field, Notice, Transfer } from "@/lib/shared-cms/react";
import type { Stage } from "@/lib/shared-cms/core";
import { AdminSessionExpiredError, requestAdminJson } from "./admin-api";
import { sourceFileError } from "./gallery-workflow";

type VideoMetadata = { width: number; height: number; duration: number };
type UploadState = "idle" | "reading" | "preparing" | "uploading" | "confirming" | "success" | "error";
type PreparedUpload = { session: string; partSize: number; partCount: number };
const busyStates: UploadState[] = ["reading", "preparing", "uploading", "confirming"];
const refreshingLabel = "Refreshing gallery…";

function slugify(value: string) {
  return value.toLowerCase().replace(/\.[^.]+$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function UploadForm({ onUploaded, onViewGallery, onGuardChange, visible }: {
  onUploaded: () => Promise<void>;
  onViewGallery: () => void;
  onGuardChange: (guard: { busy: boolean; hasWork: boolean }) => void;
  visible: boolean;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const selectionId = useRef(0);
  const submitting = useRef(false);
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
  const [pendingUpload, setPendingUpload] = useState<PreparedUpload | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const busy = busyStates.includes(state) || refreshing;

  useEffect(() => {
    onGuardChange({ busy, hasWork: touched || Boolean(file) || Boolean(pendingUpload) });
  }, [busy, touched, file, pendingUpload, onGuardChange]);

  useEffect(() => {
    return () => { if (previewUrl) URL.revokeObjectURL(previewUrl); };
  }, [previewUrl]);

  useEffect(() => {
    if (!visible) preview.current?.pause();
  }, [visible]);

  useEffect(() => () => { selectionId.current++; }, []);

  async function readVideoMetadata(event: ChangeEvent<HTMLInputElement>) {
    const nextFile = event.target.files?.[0] ?? null;
    const currentSelection = ++selectionId.current;
    selectedFile.current = nextFile;
    setFile(nextFile);
    setMetadata(null);
    setPreviewUrl("");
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
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const dimensions = await new Promise<VideoMetadata>((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("The browser could not read this source in time. Try choosing it again, or use a browser that supports its codec.")), 15_000);
        video.onloadedmetadata = () => resolve({ width: video.videoWidth, height: video.videoHeight, duration: video.duration });
        video.onerror = () => reject(new Error("This browser cannot read the source video. Try a supported MOV/MP4 codec; keep your original master."));
        video.src = objectUrl;
      });
      if (currentSelection !== selectionId.current) return;
      if (!dimensions.width || !dimensions.height) throw new Error("Video dimensions are unavailable. Choose a readable MOV or MP4 source.");
      setMetadata(dimensions);
      setPreviewUrl(URL.createObjectURL(nextFile));
      setState("idle");
    } catch (error) {
      if (currentSelection !== selectionId.current) return;
      setState("error");
      setMessage(error instanceof Error ? error.message : "Could not read this video.");
    } finally {
      clearTimeout(timeout);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const input = event.currentTarget.elements.namedItem("file");
    const source = input instanceof HTMLInputElement ? input.files?.[0] : undefined;
    if (!metadata || !source || source !== selectedFile.current) {
      setState("error");
      setMessage("Choose a source video whose dimensions can be read.");
      return;
    }
    submitting.current = true;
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
    setState(pendingUpload ? "confirming" : "preparing");
    setPercent(undefined);
    setMessage(pendingUpload ? "Retrying confirmation with the same upload session. The source will not be sent again." : "Reserving a new source upload…");

    let prepared: PreparedUpload | undefined = pendingUpload ?? undefined;
    let finalizing = Boolean(pendingUpload);
    try {
      if (!prepared) {
        prepared = await requestAdminJson<PreparedUpload>("/api/admin/upload", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...details, fileName: source.name, fileSize: source.size }),
        });
        setState("uploading");
        setMessage("Sending the archival source directly to R2. Keep this page open.");
        await uploadMultipart(source, prepared, requestAdminJson, setPercent);
        setPendingUpload(prepared);
      }
      setState("confirming");
      setPercent(undefined);
      setMessage("Verifying the source and adding the clip for playback processing…");
      finalizing = true;
      for (let attempt = 0; ; attempt++) {
        try {
          await requestAdminJson<{ item: unknown }>("/api/admin/upload", {
            method: "PUT", headers: { "content-type": "application/json" },
            body: JSON.stringify({ session: prepared.session }),
          });
          break;
        } catch (error) {
          if (attempt >= 2 || error instanceof AdminSessionExpiredError) throw error;
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }
      form.reset();
      selectedFile.current = null;
      setFile(null);
      setPendingUpload(null);
      setMetadata(null);
      setPreviewUrl("");
      setTouched(false);
      setRefreshing(true);
      setState("success");
      setMessage("Source confirmed. The worker will generate playback and one poster, then publish the clip. Open Gallery and refresh to check progress.");
    } catch (error) {
      if (prepared && !finalizing) {
        await requestAdminJson("/api/admin/upload", {
          method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: prepared.session }),
        }).catch(() => {});
      }
      if (error instanceof AdminSessionExpiredError) {
        router.replace("/admin?expired=1&next=/admin/dashboard");
        return;
      }
      setState("error");
      setMessage(`${error instanceof Error ? error.message : "Upload failed."}${finalizing ? " Keep this page open and use Retry confirmation. Do not start another upload: this clip may already have been added." : " Check the connection and details, then retry this upload."}`);
      return;
    } finally {
      submitting.current = false;
    }
    try {
      await onUploaded();
    } catch (error) {
      if (error instanceof AdminSessionExpiredError) {
        router.replace("/admin?expired=1&next=/admin/dashboard");
        return;
      }
      setMessage("Source confirmed, but the gallery could not be refreshed. Open Gallery and retry loading it; do not upload the source again.");
    } finally {
      setRefreshing(false);
    }
  }

  const stage: Stage = state === "error" ? pendingUpload ? "uncertain" : "failed"
    : state === "success" ? "processing" : state === "confirming" ? "confirming"
    : state === "uploading" ? "uploading" : state === "idle" ? "ready" : "preparing";

  return (
    <section aria-labelledby="upload-heading">
      <div className="cms-section-header">
        <h1 id="upload-heading" className="sr-only">Add clip</h1>
        <p className="cms-note">MOV or MP4, up to 5 GiB. The original is kept.</p>
      </div>
      <Notice>Keep this tab open until confirmation. Reloading or signing out prevents retries. The clip publishes automatically after processing.</Notice>
      <form ref={formRef} onSubmit={submit} onChange={() => setTouched(true)} className="clip-upload" aria-busy={busy}>
        <fieldset disabled={busy || Boolean(pendingUpload)}>
          <legend>Source video</legend>
          <label className="cms-drop clip-picker" htmlFor="clip-file">
            <strong>Choose the original MOV or MP4</strong>
            <span className="cms-note">Check the edit, sound and orientation before uploading. Use a stable connection; large files may take several minutes.</span>
            <input id="clip-file" required name="file" type="file" accept="video/quicktime,video/mp4,.mov,.mp4" onChange={readVideoMetadata} />
          </label>
          {file ? <p className="cms-note clip-file-details">{file.name} · {(file.size / 1024 ** 2).toFixed(1)} MiB{metadata ? ` · ${metadata.width} × ${metadata.height}${Number.isFinite(metadata.duration) ? ` · ${Math.round(metadata.duration)} seconds` : ""}` : ""}</p> : null}
          {previewUrl ? <div className="cms-stack">
            <video ref={preview} className="clip-local-preview" src={previewUrl} controls playsInline preload="metadata" aria-label="Selected source preview" />
            <p className="cms-note">Local preview. The poster is generated automatically.</p>
          </div> : null}
        </fieldset>
        <fieldset className="clip-upload-details" disabled={busy || Boolean(pendingUpload)}>
          <legend>Gallery details</legend>
          {[
            ["slug", "Direct-link slug", "clip-name"],
            ["title", "Title", "Untitled"],
            ["client", "Client", "bur1alrites"],
            ["type", "Type", "clip"],
            ["year", "Year", String(new Date().getFullYear())],
          ].map(([name, label, placeholder]) => <Field key={name} label={label} hint={name === "slug" ? "Use a unique name with letters, numbers and hyphens." : undefined}>
            <input id={`clip-${name}`} required name={name} placeholder={placeholder} pattern={name === "slug" ? "[a-z0-9]+(-[a-z0-9]+)*" : undefined} defaultValue={name === "type" || name === "year" ? placeholder : undefined} />
          </Field>)}
        </fieldset>
        <div className="clip-transfer">
          {transferName ? <Transfer name={transferName} stage={stage} percent={state === "uploading" ? percent : undefined} detail={message || (metadata ? "Source checked locally. Complete the gallery details, then upload." : "Checking source dimensions…")} /> : null}
          {state === "error" ? <Notice error>{pendingUpload ? "Confirmation is uncertain. Only retry confirmation with the same session below." : message}</Notice> : null}
          <div className="cms-actions">
            <Action
              type="submit"
              tone="primary"
              disabled={busy || !metadata || state === "success"}
              loading={busy}
              loadingLabel={refreshing ? refreshingLabel : state === "confirming" ? "Confirming…" : state === "reading" ? "Reading source…" : "Uploading…"}
            >
              <span className="clip-upload-action-label">
                <span>{pendingUpload ? "Retry confirmation" : "Upload source"}</span>
                <span className="clip-upload-action-reserve" aria-hidden="true">{refreshingLabel}</span>
              </span>
            </Action>
            {state === "success" ? <Action disabled={refreshing} onClick={onViewGallery}>Open gallery</Action> : null}
          </div>
        </div>
      </form>
    </section>
  );
}
