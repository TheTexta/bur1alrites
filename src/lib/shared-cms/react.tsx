"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import {
  progressValue,
  readTheme,
  setTheme,
  stages,
  themes,
  type Stage,
} from "./core";

export function ThemeSelect() {
  const select = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    const input = select.current;
    const root = input?.closest<HTMLElement>(".cms");
    if (!input || !root) return;
    input.value = root.dataset.cmsTheme = readTheme();
  }, []);
  return (
    <select
      aria-label="Appearance"
      ref={select}
      className="cms-theme"
      onChange={({ currentTarget }) => {
        const root = currentTarget.closest<HTMLElement>(".cms");
        if (root) setTheme(root, currentTarget.value);
      }}
    >
      {themes.map((theme) => (
        <option value={theme} key={theme}>
          {theme === "system" ? "System" : theme === "dark" ? "Dark" : "Light"}
        </option>
      ))}
    </select>
  );
}

type Content = { children?: ReactNode };

export function WorkspaceFooter() {
  return (
    <footer className="cms-footer">
      <div className="cms-footer-ticks" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <a href="https://dextery.dev/" target="_blank" rel="noopener noreferrer">
        © Dexter Young
      </a>
    </footer>
  );
}

export function Workspace({
  title,
  navigation,
  account,
  children,
  site = "/",
  appearance = true,
  className = "",
}: Content & {
  title: string;
  navigation?: ReactNode;
  account?: ReactNode;
  site?: string | null;
  appearance?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const tray = useId();
  const hasAccount = Boolean(site || appearance || account);
  return (
    <div className={`cms cms-workspace ${className}`}>
      <header
        className="cms-masthead"
        onKeyDown={(event) => {
          if (open && event.key === "Escape" && !event.defaultPrevented) {
            setOpen(false);
            toggle.current?.focus();
          }
        }}
      >
        <div className="cms-bar">
          <strong className="cms-brand">{title}</strong>
          {navigation && (
            <nav className="cms-nav" aria-label="Workspace">
              {navigation}
            </nav>
          )}
          {hasAccount && (
            <button
              className="cms-toggle"
              ref={toggle}
              type="button"
              aria-controls={tray}
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {open ? "Close" : "Account"}
            </button>
          )}
          <span data-header-gutter-ticks="" aria-hidden="true" />
        </div>
        {hasAccount && (
          <div className="cms-account" id={tray} hidden={!open}>
            {site && (
              <a href={site} target="_blank" rel="noopener noreferrer">
                View site
              </a>
            )}
            {appearance && <ThemeSelect />}
            {account}
          </div>
        )}
      </header>
      {children}
      {children !== undefined && <WorkspaceFooter />}
    </div>
  );
}

export function Action({
  tone = "secondary",
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: "primary" | "secondary" | "quiet" | "danger";
}) {
  return (
    <button
      type={type}
      className={`cms-action ${className}`}
      data-tone={tone}
      {...props}
    />
  );
}

export function Field({
  label,
  hint,
  children,
}: Content & { label: string; hint?: string }) {
  return (
    <label className="cms-field">
      <span>{label}</span>
      {children}
      {hint && <small className="cms-note">{hint}</small>}
    </label>
  );
}

export function Notice({
  children,
  error = false,
}: Content & { error?: boolean }) {
  return (
    <div className="cms-notice" role={error ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function Transfer({
  name,
  stage,
  percent,
  children,
  detail,
}: Content & {
  name: string;
  stage: Stage;
  percent?: number;
  detail?: string;
}) {
  const value = progressValue(percent);
  const busy = ["preparing", "uploading", "processing", "confirming"].includes(
    stage,
  );
  return (
    <div className="cms-entry cms-transfer" data-stage={stage}>
      <div className="cms-row">
        <strong>{name}</strong>
        <span className="cms-actions">
          <span role="status">{stages[stage]}</span>
          {busy && value != null && <span>{value}%</span>}
        </span>
      </div>
      {busy && (
        <progress
          className="cms-progress"
          max={100}
          value={value}
          aria-label={`${name}: ${stages[stage]}`}
        />
      )}
      {detail && <p className="cms-note">{detail}</p>}
      {children}
    </div>
  );
}

// Mount while reviewing. The caller owns the action's result and closes the
// review on success. Escape and the initial focus both favour cancellation.
export function Review({
  title,
  children,
  confirm,
  onConfirm,
  onCancel,
  busy = false,
  destructive = false,
}: Content & {
  title: string;
  confirm: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
  destructive?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  return (
    <dialog
      className="cms-review"
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2 id={heading} className="cms-title">
        {title}
      </h2>
      {children}
      <div className="cms-actions">
        <Action disabled={busy} onClick={onCancel}>
          Cancel
        </Action>
        <Action
          disabled={busy}
          tone={destructive ? "danger" : "primary"}
          onClick={onConfirm}
        >
          {busy ? "Saving…" : confirm}
        </Action>
      </div>
    </dialog>
  );
}
