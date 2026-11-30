import type { CatalogStore } from "@/lib/catalog/store";
import type { CommerceAdapter } from "@/lib/commerce/types";
import { type CodeIndex, resolveCode } from "./resolve";

/**
 * CODE-60: the short, permanent product link printed in a tag's QR — `/q/{colour SKU}` or `/q/{size SKU}`.
 * Resolved on every request, so the printed link survives handle / URL changes:
 * - a live product → 308 to its page (`?size=M` preselected for a size SKU);
 * - retired code / unpublished colour → 302 to the style's live colour, else its category, else search;
 * - unknown → 404.
 * Only paths on this site are ever returned (never a URL from the code or the request).
 */
export type LinkResult = { status: 308 | 302; location: string } | { status: 404 };

export interface LinkDeps {
  commerce: Pick<CommerceAdapter, "getProductById">;
  index: CodeIndex;
  /** Own backend: stored records (for an unpublished colour's style and category). Null on the mock catalogue. */
  catalog: Pick<CatalogStore, "getRecord" | "listRecords"> | null;
}

const HANDLE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const productPath = (handle: string, size: string | null) => (HANDLE_RE.test(handle) ? `/products/${handle}${size ? `?size=${encodeURIComponent(size)}` : ""}` : null);

export async function resolveProductLink(deps: LinkDeps, raw: string): Promise<LinkResult> {
  const r = await resolveCode(deps.index, raw);
  if (r.kind === "unknown") return { status: 404 };
  const size = r.kind === "unit" ? r.size : r.kind === "retired" ? r.size : null;

  // Live (the storefront only returns active products).
  const live = await deps.commerce.getProductById(r.productId);
  if (live) {
    const path = productPath(live.handle, live.sizes.some((s) => s.label === size) ? size : null);
    if (path) return { status: r.kind === "retired" ? 302 : 308, location: path };
  }

  // Not live: the style's live colour, else the category, else search.
  const rec = deps.catalog ? await deps.catalog.getRecord(r.productId) : null;
  if (rec && deps.catalog) {
    const sibling = (await deps.catalog.listRecords()).find((x) => x.styleId === rec.styleId && x.status === "active" && x.id !== rec.id);
    if (sibling) {
      const path = productPath(sibling.handle, null);
      if (path) return { status: 302, location: path };
    }
    if (/^[a-z0-9-]{1,60}$/.test(rec.category)) return { status: 302, location: `/men/${rec.category}` };
  }
  return { status: 302, location: `/search?q=${encodeURIComponent(r.code ?? "")}` };
}
