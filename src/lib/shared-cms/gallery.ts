/** Shared between the React contact sheet and the inline Astro media picker. */
export function gallerySize(width?: number | null, height?: number | null) {
  if (!width || !height || width <= 0 || height <= 0) return;
  const ratio = width / height;
  if (Number.isFinite(ratio)) return { "--cms-ratio": ratio };
}

export function mountGallery(grid: HTMLElement, frame: HTMLElement) {
  let current: HTMLElement | null = null;
  const hide = () => {
    current = null;
    frame.removeAttribute("data-visible");
  };
  const eligible = (tile: HTMLElement) =>
    tile.matches("button:enabled, a[href]") &&
    !tile.closest('[aria-hidden="true"], [aria-disabled="true"], [hidden], [inert]') &&
    tile.closest(".cms-gallery") === grid &&
    !grid.querySelector(".cms-thumbnail:focus-visible");
  const position = (photo: HTMLElement) => {
    current = photo;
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
      event.target instanceof Element && event.target.closest<HTMLElement>(".cms-thumbnail");
    // Keep travel continuous across gaps, but never highlight static previews.
    if (photo) {
      if (eligible(photo)) position(photo);
      else hide();
    } else if (event.target !== grid) hide();
  }
  function realign() {
    if (!current) return;
    if (eligible(current) && current.matches(":hover")) position(current);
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
  const resize = window.ResizeObserver && new ResizeObserver(realign);
  resize?.observe(grid);
  const mutations = new MutationObserver(realign);
  mutations.observe(grid, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled", "aria-disabled", "aria-hidden", "hidden", "inert", "href"],
  });
  const focus = () => {
    if (grid.querySelector(".cms-thumbnail:focus-visible")) hide();
  };
  grid.addEventListener("focusin", focus);
  grid.addEventListener("keydown", hide);
  grid.addEventListener("load", loaded, true);
  grid.addEventListener("pointerover", hover);
  grid.addEventListener("pointerleave", hide);
  grid.addEventListener("pointercancel", hide);
  return () => {
    resize?.disconnect();
    mutations.disconnect();
    hide();
    grid.removeEventListener("focusin", focus);
    grid.removeEventListener("keydown", hide);
    grid.removeEventListener("load", loaded, true);
    grid.removeEventListener("pointerover", hover);
    grid.removeEventListener("pointerleave", hide);
    grid.removeEventListener("pointercancel", hide);
  };
}
