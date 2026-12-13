/** Shared between the React contact sheet and the inline Astro media picker. */
export function gallerySize(width?: number | null, height?: number | null) {
  if (!width || !height || width <= 0 || height <= 0) return;
  const ratio = width / height;
  if (Number.isFinite(ratio)) return { "--cms-ratio": ratio };
}

export function mountGallery(grid: HTMLElement, frame: HTMLElement) {
  const hide = () => frame.removeAttribute("data-visible");
  const position = (photo: HTMLElement) => {
    const bounds = grid.getBoundingClientRect();
    const tile = photo.getBoundingClientRect();
    const zoom = grid.currentCSSZoom || 1;
    frame.style.transform = `translate(${(tile.left - bounds.left) / zoom}px, ${(tile.top - bounds.top) / zoom}px)`;
    frame.style.width = `${tile.width / zoom}px`;
    frame.style.height = `${tile.height / zoom}px`;
    if (!frame.hasAttribute("data-visible")) {
      // Fade in at the first tile, never slide in from a previous visit.
      frame.getBoundingClientRect();
      frame.setAttribute("data-visible", "");
    }
  };
  function hover(event: PointerEvent) {
    if (event.pointerType === "touch") return hide();
    const photo =
      event.target instanceof Element &&
      event.target.closest<HTMLElement>(".cms-thumbnail");
    if (photo && !photo.matches(':disabled, [aria-hidden="true"]'))
      position(photo);
  }
  function realign() {
    if (!frame.hasAttribute("data-visible")) return;
    const hovered = grid.querySelector<HTMLElement>(
      '.cms-thumbnail:hover:not(:disabled, [aria-hidden="true"])',
    );
    if (hovered) position(hovered);
    else hide();
  }
  // Private libraries and old graph records may lack intrinsic dimensions.
  // Learn them from the existing preview request, including cached images.
  function sizePreview(target: EventTarget | null) {
    if (!(target instanceof HTMLImageElement)) return;
    const item = target.closest<HTMLElement>(".cms-gallery-item");
    if (!item || item.style.getPropertyValue("--cms-ratio")) return;
    const size = gallerySize(target.naturalWidth, target.naturalHeight);
    if (size) {
      item.style.setProperty("--cms-ratio", String(size["--cms-ratio"]));
      realign();
    }
  }
  const loaded = (event: Event) => sizePreview(event.target);
  grid.querySelectorAll("img").forEach(sizePreview);
  const resize = new ResizeObserver(realign);
  resize.observe(grid);
  grid.addEventListener("load", loaded, true);
  grid.addEventListener("pointerover", hover);
  grid.addEventListener("pointerleave", hide);
  grid.addEventListener("pointercancel", hide);
  return () => {
    resize.disconnect();
    hide();
    grid.removeEventListener("load", loaded, true);
    grid.removeEventListener("pointerover", hover);
    grid.removeEventListener("pointerleave", hide);
    grid.removeEventListener("pointercancel", hide);
  };
}
