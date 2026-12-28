export function createCatalogStatusUpdater({ request, enabled }) {
  return async function updateCatalogStatus(slug, status, processingError = null) {
    if (!enabled) return;

    const publicationFilter = status === "published" && processingError === null
      ? "&or=(status.neq.published,processing_error.not.is.null)"
      : "";
    const response = await request(
      `gallery_items?slug=eq.${encodeURIComponent(slug)}&status=neq.archived${publicationFilter}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status, processing_error: processingError }),
      },
    );

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Could not update catalog status for ${slug}: ${text.trim() || response.statusText}`);
    }
  };
}
