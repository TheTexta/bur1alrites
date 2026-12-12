export const themes = ["system", "light", "dark"] as const;
export type Theme = (typeof themes)[number];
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
  try {
    localStorage.setItem(preference, value);
  } catch {
    // The preference still applies to this workspace.
  }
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
