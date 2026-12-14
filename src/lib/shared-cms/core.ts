export const themes = ["system", "light", "dark"] as const;
export type Theme = (typeof themes)[number];
export type ControlSize = "compact" | "default" | "comfortable";

export function descriptionIds(...values: (string | undefined)[]) {
  return [...new Set(values.join(" ").split(/\s+/).filter(Boolean))].join(" ") || undefined;
}

export function fieldRequirement(required?: boolean, optional?: boolean) {
  return required ? "Required" : optional ? "Optional" : undefined;
}

export type Sort = { column: string; direction: "ascending" | "descending" };
export function nextSort(sort: Sort | undefined, column: string): Sort {
  return {
    column,
    direction:
      sort?.column === column && sort.direction === "ascending" ? "descending" : "ascending",
  };
}

export function selectIds(selection: readonly string[], ids: readonly string[], checked: boolean) {
  const next = new Set(selection);
  for (const id of ids) {
    if (checked) next.add(id);
    else next.delete(id);
  }
  return [...next];
}

export function commandMatches<T extends { label: string; aliases?: readonly string[] }>(
  commands: readonly T[],
  query: string,
) {
  const term = query.trim().toLowerCase();
  return commands.filter((command) =>
    [command.label, ...(command.aliases ?? [])].some((text) => text.toLowerCase().includes(term)),
  );
}

export function optionId(base: string, id: string) {
  return `${base}-option-${encodeURIComponent(id)}`;
}
const preference = "dextery.cms.theme.v1";

export function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(preference);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Private browsing can block storage.
  }
  return "system";
}

export function setTheme(root: HTMLElement, value: string) {
  if (value !== "light" && value !== "dark" && value !== "system") return;
  root.dataset.cmsTheme = value;
  root.querySelectorAll?.<HTMLSelectElement>("[data-cms-theme-select]").forEach((input) => {
    if (input.closest(".cms") === root) input.value = value;
  });
  try {
    localStorage.setItem(preference, value);
  } catch {
    // The preference still applies to this workspace.
  }
}

export function mountTheme(input: HTMLSelectElement) {
  const root = input.closest<HTMLElement>(".cms");
  if (!root) return;
  input.value = root.dataset.cmsTheme ??= readTheme();
  const change = () => setTheme(root, input.value);
  input.addEventListener("change", change);
  return () => input.removeEventListener("change", change);
}

export function mountWorkspace(root: HTMLElement) {
  const header = root.querySelector<HTMLElement>(":scope > .cms-masthead");
  const toggle = header?.querySelector<HTMLButtonElement>(".cms-toggle");
  const tray = header?.querySelector<HTMLElement>(".cms-account");
  const cleanups = Array.from(root.querySelectorAll<HTMLSelectElement>("[data-cms-theme-select]"))
    .filter((input) => input.closest(".cms") === root)
    .map(mountTheme);
  cleanups.push(mountMasthead(header));
  const show = (open: boolean) => {
    if (!tray || !toggle) return;
    tray.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "Close" : "Account";
  };
  const click = () => show(!!tray?.hidden);
  const key = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !event.isComposing &&
      tray &&
      !tray.hidden &&
      !header?.querySelector(":modal,:popover-open")
    ) {
      event.preventDefault();
      show(false);
      toggle?.focus();
    }
  };
  toggle?.addEventListener("click", click);
  header?.addEventListener("keydown", key);
  return () => {
    toggle?.removeEventListener("click", click);
    header?.removeEventListener("keydown", key);
    cleanups.splice(0).forEach((dispose) => dispose?.());
  };
}

// Wrapped navigation and the Account tray both change the fixed header's height.
export function mountMasthead(header: HTMLElement | null) {
  const root = header?.parentElement;
  if (!header || !root || root.hasAttribute("data-cms-inline") || !window.ResizeObserver) return;
  const observer = new ResizeObserver(([entry]) => {
    root.style.setProperty(
      "--cms-header-height",
      `${entry.borderBoxSize?.[0]?.blockSize ?? header.offsetHeight}px`,
    );
    root.dataset.cmsMeasured = "";
  });
  observer.observe(header, { box: "border-box" });
  return () => {
    observer.disconnect();
    delete root.dataset.cmsMeasured;
    root.style.removeProperty("--cms-header-height");
  };
}

// Top-layer popovers stay in the themed DOM and escape overflow containers.
export function mountPopover(anchor: HTMLElement, surface: HTMLElement) {
  surface.showPopover();
  function place() {
    const rect = anchor.getBoundingClientRect();
    const zoom = surface.currentCSSZoom || 1;
    const gap = 6;
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    surface.style.maxWidth = `${(width - 2 * gap) / zoom}px`;
    const above = rect.top,
      below = height - rect.bottom;
    surface.style.maxHeight = `${Math.max(0, Math.max(above, below) - 2 * gap) / zoom}px`;
    const box = surface.getBoundingClientRect();
    const left = getComputedStyle(anchor).direction === "rtl" ? rect.right - box.width : rect.left;
    const top =
      below < box.height + 2 * gap && above > below
        ? rect.top - box.height - gap
        : rect.bottom + gap;
    surface.style.left = `${Math.max(gap, Math.min(left, width - box.width - gap)) / zoom}px`;
    surface.style.top = `${Math.max(gap, Math.min(top, height - box.height - gap)) / zoom}px`;
  }
  place();
  let frame = 0;
  const schedule = () => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
  };
  const scroll = (event: Event) => {
    if (event.target instanceof Node && event.target.contains(anchor)) schedule();
  };
  const observer = window.ResizeObserver && new ResizeObserver(schedule);
  observer?.observe(anchor);
  observer?.observe(surface);
  window.addEventListener("resize", schedule);
  document.addEventListener("scroll", scroll, true);
  return () => {
    observer?.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener("resize", schedule);
    document.removeEventListener("scroll", scroll, true);
    if (surface.matches(":popover-open")) surface.hidePopover();
  };
}

export const stages = {
  preparing: "Preparing files",
  uploading: "Uploading",
  confirming: "Confirming upload",
  processing: "Preparing playback",
  ready: "Ready",
  published: "Published",
  archived: "Archived",
  failed: "Needs attention",
  uncertain: "Check upload status before trying again",
};

export type Stage = keyof typeof stages;

export function progressValue(value?: number) {
  return value != null && Number.isFinite(value)
    ? Math.min(100, Math.max(0, Math.floor(value)))
    : undefined;
}

// Local selection only. Matching metadata is a hint, never proof of identity.
export function possibleDuplicates(files: readonly File[]) {
  const keys = new Set<string>();
  return files.filter(({ name, size, lastModified }) => {
    const key = JSON.stringify([name, size, lastModified]);
    if (keys.has(key)) return true;
    keys.add(key);
    return false;
  });
}
