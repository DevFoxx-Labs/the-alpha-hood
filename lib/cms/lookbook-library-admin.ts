import type { AlertStore } from "@/lib/alerts/service";
import { FILM_IDS } from "@/lib/brand/films";
import type { CatalogAdminDeps } from "@/lib/catalog/admin";
import { revisionOf, write } from "@/lib/catalog/taxonomy";
import { asObject } from "@/lib/validation";
import { HOMEPAGE_LIMITS, LOOKBOOK_IMAGES } from "./homepage";
import { checkLookbookRefs, pickedStock } from "./homepage-admin";
import { applyLibraryAction, LIBRARY_LIMITS, libraryLookbooks, parseLibraryAction } from "./lookbook-library";
import { lookbookStats } from "./lookbook-stats";

/**
 * Admin → Lookbooks (LB-D3 / A9), server side — one service for the API. Reads and saves `lookbooks` in the catalogue
 * documents with the same optimistic revision as the homepage (a stale save → 409, nothing lost).
 */
export async function libraryView(deps: CatalogAdminDeps, alerts?: AlertStore) {
  const docs = await deps.store.getDocs();
  const lib = docs?.lookbooks ?? { entries: [] };
  const picked = new Set(libraryLookbooks(lib).flatMap((lb) => lb.looks.flatMap((l) => l.productIds)));
  const { stock, productTitles } = await pickedStock(deps, picked, alerts);
  const stats = await lookbookStats();
  return {
    revision: docs?.revision ?? 0,
    entries: lib.entries,
    stock,
    productTitles,
    lookbookImages: LOOKBOOK_IMAGES,
    limits: { ...HOMEPAGE_LIMITS, entries: LIBRARY_LIMITS.entries, history: LIBRARY_LIMITS.history },
    /** LB-D4 counts per library page (consented visitors, this server since it started). */
    stats: Object.fromEntries(Object.entries(stats.places).flatMap(([k, rows]) => (k.startsWith("lb-") ? [[k.slice(3), rows]] : []))),
    statsSince: stats.since,
    /** LB-D6: films a look can show (built by scripts/build-brand-film.py; ids only, never URLs). */
    films: FILM_IDS,
  };
}

export async function saveLibrary(deps: CatalogAdminDeps, body: unknown, now = new Date()): Promise<{ revision: number; summary: Record<string, string> }> {
  const b = asObject(body);
  const expected = revisionOf(b.revision);
  const action = parseLibraryAction(b);
  const current = await deps.store.getDocs();
  const next = applyLibraryAction(current?.lookbooks, action, now);
  // Photos must be our own cut-outs and products must exist — checked whenever a draft is saved.
  if (action.action === "save_draft") await checkLookbookRefs(deps, [action.draft]);
  const revision = await write(deps, current, { lookbooks: next }, expected);
  return { revision, summary: { action: action.action, slug: action.slug } };
}
