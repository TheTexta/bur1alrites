"use client";

import {
  cloneElement,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useId,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type CSSProperties,
  type ReactElement,
  type RefObject,
  type ReactNode,
} from "react";
import {
  descriptionIds,
  commandMatches,
  optionId,
  selectIds,
  nextSort,
  type Sort,
  fieldRequirement,
  type ControlSize,
  mountMasthead,
  progressValue,
  mountTheme,
  mountPopover,
  stages,
  themes,
  type Stage,
} from "./core";
import { gallerySize, mountGallery } from "./gallery";

export function galleryItem(width?: number | null, height?: number | null) {
  return {
    className: "cms-gallery-item",
    style: gallerySize(width, height) as CSSProperties | undefined,
  };
}

/** Supply a controlled search input and a site-specific filter select. */
export function GalleryFilters({
  children: [search, filter],
}: {
  children: [ReactElement<{ id: string }>, ReactElement<{ id: string }>];
}) {
  return (
    <div className="cms-gallery-filters">
      <div>
        <label htmlFor={search.props.id}>Find a photograph</label>
        <span>
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="10.5" cy="10.5" r="7.5" />
            <path d="m16 16 5 5" />
          </svg>
          {search}
        </span>
      </div>
      <div>
        <label htmlFor={filter.props.id}>Filter photographs</label>
        <span>
          {filter}
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </div>
    </div>
  );
}

export function ImageGallery({
  label,
  children,
  gridRef,
  className = "",
}: {
  label: string;
  children: ReactNode;
  gridRef?: RefObject<HTMLDivElement | null>;
  className?: string;
}) {
  const local = useRef<HTMLDivElement>(null);
  const grid = gridRef ?? local;
  const frame = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (grid.current && frame.current) return mountGallery(grid.current, frame.current);
  }, [grid]);
  return (
    <div ref={grid} className={`cms-gallery ${className}`} role="group" aria-label={label}>
      <span className="cms-gallery-frame" ref={frame} aria-hidden="true" />
      {children}
    </div>
  );
}

export function ThemeSelect(props: Partial<Binding>) {
  return (
    <select
      aria-label="Appearance"
      {...props}
      data-cms-theme-select=""
      ref={(input) => (input ? mountTheme(input) : undefined)}
      className="cms-theme"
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
      <div className="cms-footer-bar">
        <div className="cms-footer-ticks" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <a href="https://dextery.dev/" target="_blank" rel="noopener noreferrer">
          © Dexter Young
        </a>
      </div>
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
  inline = false,
  className = "",
}: Content & {
  title: string;
  navigation?: ReactNode;
  account?: ReactNode;
  site?: string | null;
  appearance?: boolean;
  inline?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const masthead = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!inline) return mountMasthead(masthead.current);
  }, [inline]);
  const tray = useId();
  const hasAccount = Boolean(site || appearance || account);
  return (
    <div className={`cms cms-workspace ${className}`} data-cms-inline={inline || undefined}>
      <header
        ref={masthead}
        className="cms-masthead"
        onKeyDown={(event) => {
          if (
            open &&
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing &&
            !event.currentTarget.querySelector(":modal,:popover-open")
          ) {
            event.preventDefault();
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

type ActionProps = ComponentPropsWithRef<"button"> & {
  tone?: "primary" | "secondary" | "quiet" | "danger";
  size?: ControlSize;
  loading?: boolean;
  loadingLabel?: string;
};

export function Action({
  tone = "secondary",
  className = "",
  type = "button",
  size,
  loading,
  loadingLabel = "Saving…",
  children,
  onClick,
  ...props
}: ActionProps) {
  return (
    <button
      type={type}
      className={`cms-action ${className}`}
      data-tone={tone}
      data-cms-density={size}
      {...props}
      aria-disabled={loading || props["aria-disabled"]}
      aria-busy={loading || props["aria-busy"]}
      aria-label={loading ? loadingLabel : props["aria-label"]}
      aria-labelledby={loading ? undefined : props["aria-labelledby"]}
      onClick={
        loading
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
            }
          : onClick
      }
    >
      {loading === undefined ? (
        children
      ) : (
        <>
          <span className="cms-action-label" inert={loading} aria-hidden={loading}>
            {children}
          </span>
          <span className="cms-action-label" aria-hidden={!loading}>
            {loadingLabel}
          </span>
        </>
      )}
    </button>
  );
}

export function IconButton({
  label,
  className = "",
  children,
  ...props
}: ActionProps & { label: string }) {
  if (!label.trim()) throw Error("IconButton requires a label");
  return (
    <Action {...props} aria-label={label} className={`cms-icon ${className}`}>
      <span aria-hidden="true">{children}</span>
    </Action>
  );
}

type Binding = Pick<
  ComponentPropsWithRef<"input">,
  "aria-invalid" | "aria-describedby" | "required"
> & { id: string };

export function Field({
  label,
  hint,
  children,
  error,
  required,
  optional,
  id,
  "aria-describedby": describedBy,
}: {
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  optional?: boolean;
  id?: string;
  "aria-describedby"?: string;
  children?: ReactNode | ((binding: Binding) => ReactNode);
}) {
  const key = useId();
  const native =
    isValidElement<Binding>(children) &&
    (children.type === "input" || children.type === "select" || children.type === "textarea")
      ? children
      : null;
  const binding: Binding = {
    id: native?.props.id || id || key,
    required: required || native?.props.required,
    "aria-invalid": error ? true : native?.props["aria-invalid"],
    "aria-describedby": descriptionIds(
      native?.props["aria-describedby"],
      describedBy,
      hint ? `${key}-hint` : undefined,
      error ? `${key}-error` : undefined,
    ),
  };
  const requirement = fieldRequirement(required || (optional && binding.required), optional);
  const explicit = native || typeof children === "function" || id;
  const Wrapper = explicit ? "div" : "label";
  const Label = explicit ? "label" : "span";
  return (
    <Wrapper className="cms-field">
      <span className="cms-field-label">
        <Label htmlFor={explicit ? binding.id : undefined}>
          {label}
          {requirement && (
            <span className="cms-note" aria-hidden="true">
              {" "}
              ({requirement})
            </span>
          )}
        </Label>
      </span>
      {native
        ? cloneElement(native, binding)
        : typeof children === "function"
          ? children(binding)
          : children}
      {hint && (
        <small id={`${key}-hint`} className="cms-note">
          {hint}
        </small>
      )}
      {error && (
        <small id={`${key}-error`} className="cms-field-error">
          {error}
        </small>
      )}
    </Wrapper>
  );
}

export function Checkbox({
  label,
  indeterminate = false,
  ref,
  ...props
}: Omit<ComponentPropsWithRef<"input">, "type" | "size"> & {
  label: string;
  indeterminate?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  useLayoutEffect(() => {
    const node = input.current!;
    const reset = () => {
      node.indeterminate = indeterminate;
    };
    reset();
    const form = node.form;
    form?.addEventListener("reset", reset);
    return () => form?.removeEventListener("reset", reset);
  }, [indeterminate, props.form, props.checked]);
  return (
    <label className="cms-checkbox">
      <input {...props} type="checkbox" ref={input} />
      {label}
    </label>
  );
}

export function Select({
  size,
  className = "",
  ...props
}: Omit<ComponentPropsWithRef<"select">, "size"> & { size?: ControlSize | number }) {
  const list = props.multiple || (typeof size === "number" && size > 1);
  return (
    <span className="cms-select" data-cms-density={typeof size === "string" ? size : undefined}>
      <select {...props} className={className} size={typeof size === "number" ? size : undefined} />
      {!list && (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      )}
    </span>
  );
}

type TabItem = { id: string; label: string; panel: ReactNode; disabled?: boolean };
export function Tabs({
  label,
  items,
  value,
  onChange,
  automatic = false,
}: {
  label: string;
  items: readonly TabItem[];
  value: string;
  onChange: (id: string) => void;
  automatic?: boolean;
}) {
  const base = useId();
  const list = useRef<HTMLDivElement>(null);
  const ownedFocus = useRef<{ id: string; node: HTMLElement; panel: boolean } | null>(null);
  const enabled = items.filter((item) => !item.disabled);
  const selected = enabled.find((item) => item.id === value) ?? enabled[0];
  const [focus, setFocus] = useState<string>();
  const current = enabled.find((item) => item.id === focus) ?? selected;
  if (focus !== undefined && current?.id !== focus) setFocus(undefined);
  useLayoutEffect(() => {
    const owned = ownedFocus.current;
    if (!owned) return;
    const item = items.find((item) => item.id === owned.id);
    const invalid = owned.panel ? owned.id !== selected?.id : !item || item.disabled;
    const active = list.current?.ownerDocument.activeElement;
    // A hidden panel can retain DOM focus; removal can leave it on body.
    const stillOwned =
      active === owned.node ||
      (active === owned.node.ownerDocument.body &&
        (!owned.node.isConnected ||
          !!owned.node.closest("[hidden]") ||
          owned.node.matches(":disabled")));
    if (invalid) {
      ownedFocus.current = null;
      if (!stillOwned) return;
      const target =
        selected &&
        list.current?.ownerDocument.getElementById(
          `tab-${base}-${encodeURIComponent(selected.id)}`,
        );
      (target || list.current)?.focus();
    }
  });
  return (
    <div
      className="cms-tabs"
      onBlurCapture={(event) => {
        const node = event.target as HTMLElement;
        if (
          (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) ||
          (!event.relatedTarget &&
            node.isConnected &&
            !node.closest("[hidden]") &&
            !node.matches(":disabled"))
        )
          ownedFocus.current = null;
      }}
    >
      <div
        ref={list}
        role="tablist"
        tabIndex={-1}
        aria-label={label}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
            setFocus(undefined);
        }}
      >
        {items.map((item) => {
          const key = `${base}-${encodeURIComponent(item.id)}`;
          return (
            <button
              key={item.id}
              id={`tab-${key}`}
              type="button"
              role="tab"
              aria-controls={`panel-${key}`}
              aria-selected={item === selected}
              disabled={item.disabled}
              tabIndex={current === item ? 0 : -1}
              onFocus={(event) => {
                ownedFocus.current = { id: item.id, node: event.target, panel: false };
                setFocus(item.id);
              }}
              onClick={() => onChange(item.id)}
              onKeyDown={(event) => {
                const buttons = list.current!.querySelectorAll<HTMLButtonElement>("button:enabled");
                const i = enabled.indexOf(item);
                const index = (
                  {
                    ArrowLeft: i - 1,
                    ArrowRight: i + 1,
                    Home: 0,
                    End: enabled.length - 1,
                  } as Record<string, number>
                )[event.key];
                if (index === undefined) return;
                event.preventDefault();
                const next = (index + enabled.length) % enabled.length;
                buttons[next].focus();
                if (automatic) onChange(enabled[next].id);
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {items.map((item) => {
        const key = `${base}-${encodeURIComponent(item.id)}`;
        return (
          <div
            role="tabpanel"
            key={item.id}
            tabIndex={0}
            aria-labelledby={`tab-${key}`}
            id={`panel-${key}`}
            hidden={selected !== item}
            onFocus={(event) => {
              ownedFocus.current = { id: item.id, node: event.target as HTMLElement, panel: true };
            }}
          >
            {item.panel}
          </div>
        );
      })}
    </div>
  );
}

// Non-modal top layers consume Escape before the browser cancels a parent dialog.
const layers: HTMLElement[] = [];
function usePopover<T extends HTMLElement>(open: boolean, close: () => void) {
  const anchor = useRef<T>(null);
  const surface = useRef<T>(null);
  const dismiss = useRef(close);
  useLayoutEffect(() => {
    dismiss.current = close;
  });
  useLayoutEffect(() => {
    if (!open) return;
    const panel = surface.current!;
    const target = anchor.current!;
    const cleanup = mountPopover(target, panel);
    layers.push(panel);
    function key(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.key !== "Escape" ||
        layers.at(-1) !== panel
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(":modal") !== panel.closest(":modal")
      )
        return;
      event.preventDefault();
      dismiss.current();
    }
    document.addEventListener("keydown", key);
    return () => {
      layers.splice(layers.indexOf(panel), 1);
      document.removeEventListener("keydown", key);
      cleanup();
    };
  }, [open]);
  return { anchor, surface };
}

export function Tooltip({
  text,
  children,
}: {
  text: string;
  children: ReactElement<{ "aria-describedby"?: string }>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const dismissed = useRef(false);
  const timer = useRef<number>(undefined);
  const { anchor, surface } = usePopover<HTMLSpanElement>(open, () => {
    dismissed.current = true;
    setOpen(false);
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  function show() {
    clearTimeout(timer.current);
    if (!dismissed.current) setOpen(true);
  }
  function leave() {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!anchor.current?.matches(":hover,:focus-within")) {
        dismissed.current = false;
        setOpen(false);
      }
    }, 150);
  }
  return (
    <span
      className="cms-anchor"
      ref={anchor}
      onFocus={show}
      onBlur={leave}
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") show();
      }}
      onPointerLeave={leave}
    >
      {cloneElement(children, {
        "aria-describedby": descriptionIds(
          children.props["aria-describedby"],
          open ? id : undefined,
        ),
      })}
      <span ref={surface} popover="manual" className="cms-popover cms-tip" role="tooltip" id={id}>
        {text}
      </span>
    </span>
  );
}

type MenuItem = {
  id: string;
  label: string;
  disabled?: boolean;
  description?: string;
  onSelect: () => void;
};

function revealMenuItem(button: HTMLButtonElement) {
  const panel = button.closest<HTMLElement>('[role="menu"]');
  if (!panel) return;
  const item = button.getBoundingClientRect();
  const box = panel.getBoundingClientRect();
  const zoom = panel.currentCSSZoom || 1;
  const top = box.top + panel.clientTop * zoom;
  const bottom = top + panel.clientHeight * zoom;
  // Scroll only the menu, never its ancestors or the page.
  if (item.top < top) panel.scrollTop += (item.top - top) / zoom;
  else if (item.bottom > bottom) panel.scrollTop += (item.bottom - bottom) / zoom;
}

function focusItem(button?: HTMLButtonElement) {
  if (!button) return;
  button.focus({ preventScroll: true });
  revealMenuItem(button);
}

// A synchronous menu command may open a dialog in the same workspace.
// Transfer the return target without focusing it on the way to the dialog.
const menuOrigins = new WeakMap<Element, { button: HTMLButtonElement; claimed: boolean }>();
export function Menu({ label, items }: { label: string; items: readonly MenuItem[] }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const last = useRef(false);
  const search = useRef({ text: "", time: 0 });
  const focused = useRef<{ id: string; node: HTMLButtonElement; disabled?: boolean } | null>(null);
  const previousIds = useRef(items.map((item) => item.id));
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  const { anchor, surface } = usePopover<HTMLDivElement>(open, close);
  if (open && !items.length) setOpen(false);
  useLayoutEffect(() => {
    if (!open) return;
    const buttons = surface.current!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    const enabled = Array.from(buttons).filter(
      (button) => button.getAttribute("aria-disabled") !== "true",
    );
    search.current = { text: "", time: 0 };
    focusItem(enabled[last.current ? enabled.length - 1 : 0] ?? buttons[0]);
    function keepVisible() {
      const active = surface.current?.ownerDocument.activeElement;
      if (active instanceof HTMLButtonElement && surface.current?.contains(active))
        revealMenuItem(active);
    }
    const observer = window.ResizeObserver && new ResizeObserver(keepVisible);
    observer?.observe(surface.current!);
    function outside(event: Event) {
      if (!anchor.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      observer?.disconnect();
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open, anchor, surface]);
  useLayoutEffect(() => {
    const oldIds = previousIds.current;
    previousIds.current = items.map((item) => item.id);
    const owned = focused.current;
    const active = surface.current!.ownerDocument.activeElement;
    const stillOwned =
      owned &&
      (active === owned.node ||
        (active === owned.node.ownerDocument.body && !owned.node.isConnected));
    if (!open) {
      focused.current = null;
      if (!items.length && stillOwned) trigger.current?.focus({ preventScroll: true });
      return;
    }
    if (!owned || !stillOwned) return;
    const item = items.find((item) => item.id === owned.id);
    const retained = item && (!item.disabled || owned.disabled);
    if (retained && owned.node.isConnected) {
      owned.disabled = item.disabled;
      revealMenuItem(owned.node);
      return;
    }
    // Adding/removing a Tooltip replaces the button, but not its command ID.
    const index = oldIds.indexOf(owned.id);
    const next = retained
      ? item
      : ([...oldIds.slice(index + 1), ...oldIds.slice(0, index)]
          .map((id) => items.find((item) => item.id === id && !item.disabled))
          .find(Boolean) ?? items.find((item) => !item.disabled));
    if (!next) {
      close();
      return;
    }
    focusItem(
      Array.from(surface.current!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
        (button) => button.dataset.cmsMenuId === next.id,
      ),
    );
  }, [open, items, surface]);
  return (
    <div ref={anchor} className="cms-anchor">
      <Action
        ref={trigger}
        aria-disabled={!items.length || undefined}
        aria-expanded={open}
        aria-controls={id}
        aria-haspopup="menu"
        onClick={() => {
          if (!items.length) return;
          last.current = false;
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (!items.length) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            last.current = event.key === "ArrowUp";
            setOpen(true);
          }
        }}
      >
        {label}
      </Action>
      <div
        role="menu"
        ref={surface}
        aria-label={label}
        id={id}
        popover="manual"
        className="cms-popover cms-menu"
        onBlurCapture={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
            focused.current = null;
          else if (!event.relatedTarget && (event.target as HTMLElement).isConnected)
            focused.current = null;
        }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey) return;
          if (event.key === "Tab") {
            close();
            return;
          }
          const buttons = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
          );
          const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
          let next = (
            { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: buttons.length - 1 } as Record<
              string,
              number
            >
          )[event.key];
          if (event.key.length === 1 && event.key !== " " && !event.metaKey && !event.ctrlKey) {
            const now = Date.now();
            const text =
              (now - search.current.time > 600 ? "" : search.current.text) +
              event.key.toLowerCase();
            search.current = { text, time: now };
            const match = [...buttons.slice(i + 1), ...buttons.slice(0, i + 1)].find((b) =>
              b.textContent?.toLowerCase().startsWith(text),
            );
            if (match) next = buttons.indexOf(match);
          }
          if (next === undefined) return;
          event.preventDefault();
          focusItem(buttons[(next + buttons.length) % buttons.length]);
        }}
      >
        {open &&
          items.map((item) => {
            const button = (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-cms-menu-id={item.id}
                tabIndex={-1}
                aria-disabled={item.disabled}
                onFocus={(event) => {
                  focused.current = {
                    id: item.id,
                    node: event.currentTarget,
                    disabled: item.disabled,
                  };
                }}
                onClick={() => {
                  if (!item.disabled) {
                    const button = trigger.current!;
                    const root = button.closest(".cms") ?? button.ownerDocument.body;
                    const origin = { button, claimed: false };
                    menuOrigins.set(root, origin);
                    setOpen(false);
                    item.onSelect();
                    queueMicrotask(() => {
                      if (menuOrigins.get(root) !== origin) return;
                      menuOrigins.delete(root);
                      if (!origin.claimed && document.activeElement === document.body)
                        button.focus({ preventScroll: true });
                    });
                  }
                }}
              >
                {item.label}
              </button>
            );
            return item.description ? (
              <Tooltip key={item.id} text={item.description}>
                {button}
              </Tooltip>
            ) : (
              button
            );
          })}
      </div>
    </div>
  );
}

type ToastMessage = { id: string; text: string };
// Five total messages, FIFO; discard new overflow without recording its ID.
// Retain at most 100 accepted IDs for 30 seconds; queued IDs stay unique.
// Pass simultaneous events together so React doesn't overwrite earlier updates.
export function Toast({
  message,
  persistent = false,
}: {
  message: ToastMessage | readonly ToastMessage[] | null;
  persistent?: boolean;
}) {
  const seen = useRef(new Map<string, number>());
  const pending = useRef<ToastMessage[]>([]);
  const [current, setCurrent] = useState<ToastMessage>();
  const budget = useRef<{ id: string; remaining: number } | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const advance = (id: string) => {
    if (pending.current[0]?.id !== id) return;
    pending.current.shift();
    setCurrent(pending.current[0]);
  };
  useEffect(() => {
    if (!message) return;
    const now = performance.now();
    for (const [id, accepted] of seen.current)
      if (now - accepted >= 30_000) seen.current.delete(id);
    for (const event of "id" in message ? [message] : message) {
      if (pending.current.length >= 5) break;
      if (seen.current.has(event.id) || pending.current.some((item) => item.id === event.id))
        continue;
      seen.current.set(event.id, now);
      if (seen.current.size > 100) seen.current.delete(seen.current.keys().next().value!);
      pending.current.push({ ...event });
    }
    setCurrent(pending.current[0]);
  }, [message]);
  useEffect(() => {
    if (!current) {
      budget.current = null;
      return;
    }
    const element = region.current!;
    const doc = element.ownerDocument;
    const win = doc.defaultView!;
    if (budget.current?.id !== current.id) budget.current = { id: current.id, remaining: 6000 };
    const time = budget.current;
    let timer: number | undefined;
    let started = 0;
    let hovered = element.matches(":hover");
    let focused = element.contains(doc.activeElement);
    // Focus belongs to the innermost active modal, including Review in Drawer.
    const blocked = () => {
      if (persistent || hovered || focused || doc.hidden) return true;
      const modal = doc.activeElement?.closest(":modal") ?? doc.querySelector(":modal");
      return !!modal && !modal.contains(element);
    };
    const stop = () => {
      if (timer === undefined) return;
      win.clearTimeout(timer);
      timer = undefined;
      time.remaining = Math.max(0, time.remaining - (performance.now() - started));
    };
    const sync = () => {
      if (blocked()) return stop();
      if (timer !== undefined) return;
      started = performance.now();
      timer = win.setTimeout(() => {
        timer = undefined;
        time.remaining = 0;
        if (!blocked()) advance(current.id);
      }, time.remaining);
    };
    const enter = () => {
      hovered = true;
      sync();
    };
    const leave = () => {
      hovered = false;
      sync();
    };
    const focus = () => {
      focused = true;
      sync();
    };
    const blur = (event: FocusEvent) => {
      focused = !!event.relatedTarget && element.contains(event.relatedTarget as Node);
      sync();
    };
    element.addEventListener("pointerenter", enter);
    element.addEventListener("pointerleave", leave);
    element.addEventListener("focusin", focus);
    element.addEventListener("focusout", blur);
    const observer = new MutationObserver(sync);
    observer.observe(doc.body, { subtree: true, childList: true, attributeFilter: ["open"] });
    doc.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      stop();
      observer.disconnect();
      doc.removeEventListener("visibilitychange", sync);
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("focusin", focus);
      element.removeEventListener("focusout", blur);
    };
  }, [current, persistent]);
  const dismiss = () => {
    const element = region.current!;
    const doc = element.ownerDocument;
    // Only a manual final dismissal while owning focus may restore it.
    if (pending.current.length === 1 && element.contains(doc.activeElement)) {
      const modal = element.closest(":modal");
      const usable = (target: HTMLElement | null): target is HTMLElement =>
        !!target?.isConnected &&
        !!target.getClientRects().length &&
        !target.matches(":disabled,[aria-disabled=true]") &&
        !target.closest("[hidden],[inert]") &&
        (!modal || modal.contains(target));
      let target = returnTo.current;
      if (!usable(target)) {
        const scope = element.closest(".cms") ?? doc.body;
        const candidates = Array.from(
          scope.querySelectorAll<HTMLElement>("button,a[href],input,select,textarea,[tabindex]"),
        ).filter((item) => item.tabIndex >= 0 && !element.contains(item) && usable(item));
        target =
          candidates
            .filter(
              (item) => item.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
            )
            .at(-1) ??
          candidates[0] ??
          null;
      }
      if (usable(target)) target.focus();
    }
    if (current) advance(current.id);
  };
  return (
    <div
      ref={region}
      className="cms-toast"
      onFocus={(event) => {
        if (
          event.relatedTarget instanceof HTMLElement &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          returnTo.current = event.relatedTarget;
      }}
    >
      <span role="status" aria-live="polite" aria-atomic="true">
        {current && <span key={current.id}>{current.text}</span>}
      </span>
      {current && (
        <Action
          size="compact"
          tone="quiet"
          onMouseDown={(e) => e.preventDefault()}
          onClick={dismiss}
        >
          Dismiss
        </Action>
      )}
    </div>
  );
}

export function Skeleton({
  kind = "text",
  ratio = "4 / 3",
}: {
  kind?: "text" | "field" | "media";
  ratio?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className="cms-skeleton"
      data-kind={kind}
      style={kind === "media" ? { aspectRatio: ratio } : undefined}
    />
  );
}

export function Notice({
  children,
  error = false,
  tone,
}: Content & { error?: boolean; tone?: "warning" | "success" }) {
  return (
    <div
      className="cms-notice"
      data-tone={error ? undefined : tone}
      role={error ? "alert" : "status"}
    >
      {!error && tone && <strong>{tone === "warning" ? "Warning: " : "Success: "}</strong>}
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
  const busy = ["preparing", "uploading", "processing", "confirming"].includes(stage);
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

function useModal(open: boolean, fallback?: RefObject<HTMLElement | null>) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || !open) return;
    const doc = node.ownerDocument;
    const root = node.closest(".cms") ?? doc.body;
    const origin = menuOrigins.get(root);
    if (origin) origin.claimed = true;
    const opener = origin?.button ?? doc.activeElement;
    // The host may replace its fallback while the dialog is open.
    const getFallback = () => fallback?.current;
    // Strict Mode probes layout effects twice. Only open the live instance.
    let disposed = false;
    queueMicrotask(() => {
      if (disposed) return;
      node.showModal();
      node.querySelector<HTMLElement>("[data-cms-initial]")?.focus();
    });
    return () => {
      disposed = true;
      if (!node.open) return;
      node.close();
      queueMicrotask(() => {
        if (doc.activeElement === doc.body && opener instanceof HTMLElement && opener.isConnected)
          opener.focus({ preventScroll: true });
        const alternative = getFallback();
        if (doc.activeElement === doc.body) alternative?.focus({ preventScroll: true });
        const target = doc.activeElement;
        if (
          !(target instanceof HTMLElement) ||
          target === doc.body ||
          (target !== opener && target !== alternative)
        )
          return;
        const rect = target.getBoundingClientRect();
        const shell = target.closest(".cms-workspace[data-cms-measured]");
        const top = shell?.querySelector(".cms-masthead")?.getBoundingClientRect().bottom ?? 0;
        const bottom =
          shell?.querySelector(".cms-footer-bar")?.getBoundingClientRect().top ?? innerHeight;
        if (
          rect.top < Math.max(0, top) ||
          rect.bottom > Math.min(innerHeight, bottom) ||
          rect.left < 0 ||
          rect.right > innerWidth
        )
          target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      });
    };
  }, [open, fallback]);
  return dialog;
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
  loadingLabel,
  fallback,
  destructive = false,
}: Content & {
  title: string;
  confirm: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
  loadingLabel?: string;
  fallback?: RefObject<HTMLElement | null>;
  destructive?: boolean;
}) {
  const dialog = useModal(true, fallback);
  const heading = useId();
  return (
    <dialog
      className="cms-review"
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2 id={heading} className="cms-title">
        {title}
      </h2>
      {children}
      <div className="cms-actions">
        <Action data-cms-initial="" disabled={busy} onClick={onCancel}>
          Cancel
        </Action>
        <Action
          loading={busy}
          loadingLabel={loadingLabel}
          tone={destructive ? "danger" : "primary"}
          onClick={onConfirm}
        >
          {confirm}
        </Action>
      </div>
    </dialog>
  );
}

export type Column<Row> = {
  id: string;
  label: string;
  render: (row: Row) => ReactNode;
  sortable?: boolean;
  numeric?: boolean;
};
type Selection<Row> = {
  ids: readonly string[];
  label: (row: Row) => string;
  onChange: (ids: string[]) => void;
};
export function DataTable<Row>({
  caption,
  rows,
  getRowId,
  columns,
  sort,
  onSort,
  selection,
  loading,
  error,
  empty = "No records.",
  children,
}: Content & {
  caption: string;
  rows: readonly Row[];
  getRowId: (row: Row) => string;
  columns: readonly Column<Row>[];
  sort?: Sort;
  onSort?: (sort: Sort) => void;
  selection?: Selection<Row>;
  loading?: boolean;
  error?: string;
  empty?: string;
}) {
  const region = useRef<HTMLDivElement>(null);
  const focused = useRef<{ control: HTMLElement; id: string; index: number } | null>(null);
  const ids = rows.map(getRowId);
  const selected = new Set(selection?.ids);
  const count = ids.filter((id) => selected.has(id)).length;
  // Moving a keyed tr can blur its descendants even if the node survives.
  useLayoutEffect(() => {
    const previous = focused.current;
    if (!previous) return;
    const index = ids.indexOf(previous.id);
    if (index === previous.index) return;
    previous.index = index;
    if (document.activeElement !== document.body) return;
    if (index >= 0 && previous.control.isConnected) previous.control.focus({ preventScroll: true });
    else region.current?.focus();
  });
  const message = error || (loading ? "Loading records…" : !rows.length ? empty : "");
  return (
    <>
      {selection && (
        <div className="cms-row">
          <span className="cms-metadata" role="status">
            {selected.size} selected
          </span>
          {children}
        </div>
      )}
      {message && <Notice error={!!error}>{message}</Notice>}
      <div
        className="cms-table-region"
        tabIndex={0}
        ref={region}
        role="region"
        aria-label={caption}
        onFocus={(e) => {
          const id = e.target.closest<HTMLElement>("[data-row-id]")?.dataset.rowId;
          focused.current =
            id === undefined ? null : { control: e.target, id, index: ids.indexOf(id) };
        }}
        onBlur={(e) => {
          if (e.relatedTarget) focused.current = null;
          else
            queueMicrotask(() => {
              if (document.activeElement === document.body) focused.current = null;
            });
        }}
      >
        <table className="cms-table" aria-busy={loading}>
          <caption>{caption}</caption>
          <thead>
            <tr>
              {selection && (
                <th scope="col">
                  <Checkbox
                    label="Select page"
                    disabled={!ids.length || loading}
                    checked={!!ids.length && count === ids.length}
                    indeterminate={count > 0 && count < ids.length}
                    onChange={(e) =>
                      selection.onChange(selectIds(selection.ids, ids, e.target.checked))
                    }
                  />
                </th>
              )}
              {columns.map((column) => {
                const direction = sort?.column === column.id ? sort.direction : undefined;
                return (
                  <th key={column.id} scope="col" aria-sort={direction}>
                    {column.sortable && onSort ? (
                      <Action
                        tone="quiet"
                        size="compact"
                        onClick={() => onSort(nextSort(sort, column.id))}
                      >
                        {column.label}
                        {direction && (
                          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                            <path
                              d={direction === "ascending" ? "M1 9L6 3l5 6" : "M1 3l5 6 5-6"}
                              fill="none"
                              stroke="currentColor"
                            />
                          </svg>
                        )}
                      </Action>
                    ) : (
                      column.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const id = ids[index];
              return (
                <tr key={id} data-row-id={id}>
                  {selection && (
                    <td>
                      <Checkbox
                        label={selection.label(row)}
                        checked={selected.has(id)}
                        disabled={loading}
                        onChange={(e) =>
                          selection.onChange(selectIds(selection.ids, [id], e.target.checked))
                        }
                      />
                    </td>
                  )}
                  {columns.map((column, i) => {
                    const Cell = i === 0 ? "th" : "td";
                    return (
                      <Cell
                        key={column.id}
                        scope={i === 0 ? "row" : undefined}
                        data-numeric={column.numeric}
                      >
                        {column.render(row)}
                      </Cell>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function Drawer({
  title,
  open,
  onClose,
  children,
  actions,
  fallback,
  busy = false,
}: Content & {
  title: string;
  open: boolean;
  onClose: () => void;
  actions?: ReactNode;
  fallback?: RefObject<HTMLElement | null>;
  busy?: boolean;
}) {
  const heading = useId();
  const dialog = useModal(open, fallback);
  return (
    <dialog
      ref={dialog}
      className="cms-review cms-drawer"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="cms-row">
        <h2 className="cms-section" id={heading}>
          {title}
        </h2>
        <Action data-cms-initial="" disabled={busy} onClick={onClose}>
          Close
        </Action>
      </header>
      {children}
      {actions && <div className="cms-actions">{actions}</div>}
    </dialog>
  );
}

export type Command = {
  id: string;
  disabled?: boolean;
  /** Change this when an ID is reused for another target or operation. */
  revision?: string;
  label: string;
  aliases?: readonly string[];
  run: () => void;
  review?: { title: string; confirm: string; detail: string };
};

function sameCommand(a: Command, b: Command) {
  return (
    !a.disabled &&
    a.id === b.id &&
    a.revision === b.revision &&
    a.label === b.label &&
    a.review?.title === b.review?.title &&
    a.review?.confirm === b.review?.confirm &&
    a.review?.detail === b.review?.detail
  );
}

export function CommandPalette({
  commands,
  open,
  onOpenChange,
  shortcut = false,
  label = "Commands",
}: {
  commands: readonly Command[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shortcut?: boolean;
  label?: string;
}) {
  const launcher = useRef<HTMLButtonElement>(null);
  const dialog = useModal(open, launcher);
  const base = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string>();
  const [review, setReview] = useState<Command>();
  const chosen = useRef<Command | null>(null);
  const matches = open ? commandMatches(commands, query).filter((item) => !item.disabled) : [];
  const pending = review && matches.find((item) => sameCommand(item, review));
  if (review && !pending) setReview(undefined);
  if (!open && query) setQuery("");
  if (!open && active !== undefined) setActive(undefined);
  const selected = matches.find((command) => command.id === active) ?? matches[0];
  const activeId = selected && optionId(base, selected.id);
  // Only run after the controlled dialog has closed and the page is no longer inert.
  useLayoutEffect(() => {
    if (open || chosen.current === null) return;
    const requested = chosen.current;
    const command = commands.find((item) => sameCommand(item, requested));
    chosen.current = null;
    command?.run();
  }, [open, commands]);
  useEffect(() => {
    if (activeId)
      document.getElementById(activeId)?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [activeId]);
  useEffect(() => {
    const button = launcher.current;
    const root = button?.closest<HTMLElement>(".cms");
    if (!shortcut || open || !root || !button) return;
    function key(event: KeyboardEvent) {
      const el = event.target;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "k" ||
        !(el instanceof HTMLElement) ||
        el.closest(".cms") !== root ||
        !button?.getClientRects().length ||
        el.isContentEditable ||
        el.closest(
          'input,textarea,select,[contenteditable],[role="textbox"],.bn-container,.bn-editor,[data-lexical-editor],dialog,[popover]',
        ) ||
        root?.querySelector(":popover-open,:modal")
      )
        return;
      event.preventDefault();
      onOpenChange(true);
    }
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [shortcut, open, onOpenChange]);
  function choose(command: Command, confirmed = false) {
    if (command.review && !confirmed) {
      setReview(command);
      return;
    }
    if (confirmed && (!review || !sameCommand(command, review))) return;
    chosen.current = command;
    onOpenChange(false);
  }
  return (
    <>
      <Action ref={launcher} onClick={() => onOpenChange(true)} aria-haspopup="dialog">
        {label}
      </Action>
      <dialog
        ref={dialog}
        className="cms-review cms-palette"
        aria-labelledby={base}
        onCancel={(event) => {
          event.stopPropagation();
          event.preventDefault();
          onOpenChange(false);
        }}
      >
        <h2 className="cms-title" id={base}>
          {label}
        </h2>
        <Field label="Find a command">
          <input
            data-cms-initial=""
            role="combobox"
            autoComplete="off"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={`${base}-list`}
            aria-activedescendant={activeId}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(undefined);
            }}
            onKeyDown={(e) => {
              if (e.defaultPrevented || e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                if (selected && !e.repeat) choose(selected);
              }
              if (!selected) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const index = matches.indexOf(selected) + (e.key === "ArrowDown" ? 1 : -1);
                setActive(matches[(index + matches.length) % matches.length].id);
              }
            }}
          />
        </Field>
        <p className="cms-note" role="status">
          {matches.length
            ? `${matches.length} ${matches.length === 1 ? "result" : "results"}`
            : "No matching commands."}
        </p>
        <div id={`${base}-list`} role="listbox" aria-label="Available commands">
          {matches.map((item) => (
            <div
              role="option"
              key={item.id}
              id={optionId(base, item.id)}
              aria-selected={item === selected}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(item)}
            >
              {item.label}
            </div>
          ))}
        </div>
        <Action onClick={() => onOpenChange(false)}>Close</Action>
        {pending?.review && (
          <Review
            title={pending.review.title}
            confirm={pending.review.confirm}
            destructive
            onCancel={() => setReview(undefined)}
            onConfirm={() => choose(pending, true)}
          >
            {pending.review.detail}
          </Review>
        )}
      </dialog>
    </>
  );
}
