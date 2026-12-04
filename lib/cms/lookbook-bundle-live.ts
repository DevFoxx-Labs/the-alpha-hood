import { landingLayout } from "./homepage";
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
