/** Cache tag on every storefront loader that reads the catalogue; admin product writes revalidate it. */
export const CATALOG_TAG = "catalog";

/**
 * Refresh the storefront pages that read catalogue-tagged data (stale-while-revalidate). Used after changes that show
 * on store pages without being a catalogue write — e.g. a #WearTheHood photo approved or removed (lookbook photos, C4).
 * A no-op outside a Next.js request (tests, scripts).
 */
export async function refreshStorefront(): Promise<void> {
  try {
    const { revalidateTag } = await import("next/cache");
    revalidateTag(CATALOG_TAG, "max");
  } catch {
    // no page cache here
  }
}
