import { landingLayout, type StoredLookbook } from "./homepage";
import { liveLookbook, lookbookBundleLooks, lookbookBundlesEnabled } from "./lookbook-bundle";
import { withLibrarySources } from "./lookbook-library";
import { storedCatalogDocs } from "./stored";
import type { Look } from "@/lib/promotions/looks";

/**
 * LB-B4, server only: the lookbook offers live right now — the live homepage layout's lookbook (with a library
 * `source` resolved) and every **published** library lookbook (archived ones never discount). The kill switch is
 * checked first, so with it off nothing is even read. A read failure means no lookbook discount (fail closed) — the
 * cart still works at full price. A piece in two offers is still discounted once (applyLooks: one look per line).
 */
export async function currentLookbookBundles(env: Record<string, string | undefined> = process.env): Promise<Look[]> {
  if (!lookbookBundlesEnabled(env)) return [];
  try {
    const docs = await storedCatalogDocs(env);
    const content = withLibrarySources(docs?.homepage, docs?.lookbooks);
    const layout = landingLayout(content, env);
    const pages = (docs?.lookbooks?.entries ?? []).filter((e) => e.status === "published" && e.published).flatMap((e) => lookbookBundleLooks(e.published, `lb-${e.slug}`, env));
    return [...lookbookBundleLooks(liveLookbook(content, layout), layout, env), ...pages];
  } catch {
    return [];
  }
}

/**
 * LB-D4 order attribution, server only: after an order is confirmed, +1 "order" for every lookbook look (homepage
 * layouts with a library source resolved, and published library pages) whose pieces are **all** in the order. Counts
 * only — no customer, order number or amount is stored. Best-effort: never throws, never delays the order.
 */
export async function countLookbookOrder(productIds: readonly string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  try {
    const { resolveLookbookCounts, recordLookbookEvent } = await import("./lookbook-stats");
    const store = resolveLookbookCounts(env);
    if (!store || !productIds.length) return 0;
    const docs = await storedCatalogDocs(env);
    const content = withLibrarySources(docs?.homepage, docs?.lookbooks);
    const { lookKey } = await import("./lookbook");
    const places: [string, StoredLookbook | undefined][] = [
      ["store", content?.lookbook],
      ["drop", content?.drop?.lookbook],
      ...(docs?.lookbooks?.entries ?? []).filter((e) => e.status === "published" && e.published).map((e): [string, StoredLookbook | undefined] => [`lb-${e.slug}`, e.published!]),
    ];
    const bought = new Set(productIds);
    let n = 0;
    for (const [place, lb] of places) {
      if (!lb?.enabled) continue;
      for (const [i, look] of lb.looks.entries()) {
        const ids = [...new Set(look.productIds)];
        if (ids.length < 2 || !ids.every((id) => bought.has(id))) continue;
        await recordLookbookEvent({ layout: place as never, look: lookKey(look, i), kind: "order" }, store);
        n++;
      }
    }
    return n;
  } catch {
    return 0;
  }
}
