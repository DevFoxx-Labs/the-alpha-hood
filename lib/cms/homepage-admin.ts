import type { AlertStore } from "@/lib/alerts/service";
import type { CatalogAdminDeps } from "@/lib/catalog/admin";
import { type Demand, demandFor } from "@/lib/catalog/hold";
import { revisionOf, write } from "@/lib/catalog/taxonomy";
import { skuKey } from "@/lib/catalog/store";
import { FILM_IDS } from "@/lib/brand/films";
import { ValidationError } from "@/lib/http/guard";
import { asObject } from "@/lib/validation";
import { BUILTIN_IMAGES, builtInContent, LOOKBOOK_AFTER_IDS, LOOKBOOK_IMAGES, lookbookMediaIdsOf, envLandingLayout, type HomepageContent, landingLayout, HOMEPAGE_LIMITS, mediaIdsOf, parseHomepage, productIdsOf, type StoredLookbook } from "./homepage";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "./mock-home";
import type { HomeBlock } from "./types";
import { checkCutout } from "@/lib/catalog/cutout";
import { lookbookStats } from "./lookbook-stats";

/**
 * Admin → Homepage, server side (one service for the API). Reads and saves `homepage` in the catalogue documents
 * with the same optimistic revision as categories / collections (a stale save → 409, nothing lost).
 */
/** A readable name for a homepage section in the "Place on the page" list. */
function sectionLabel(b: HomeBlock): string {
  const names: Partial<Record<HomeBlock["type"], string>> = { hero: "Hero", marquee: "Word tapes", category_rail: "Categories", ambassador: "Ambassador band", promo_band: "Promo band", collection_tiles: "Collection tiles", offer_tiles: "Offer tiles", product_tabs: "Trending tabs", shop_the_look: "Shop the look", product_grid: "Product grid", brand_film: "Film", campaign_band: "Campaign band", club_band: "Alpha Club", ugc_grid: "#WearTheHood", limited_edition: "Limited edition", trust_strip: "Trust strip", seo: "SEO links", product_spotlight: "Spotlight", exclusive_points: "Why it's exclusive" };
  const title = "title" in b && typeof b.title === "string" ? ` — ${b.title}` : b.type === "brand_film" && b.slot === "intro" ? " — intro" : "";
  return `${names[b.type] ?? b.type}${title}`;
}

export type PickedStock = Record<string, { styleId: string; colours: { id: string; colour: string; sku: string; status: string; soldOutHold: boolean; demand: Demand | null; sizes: { label: string; stock: number }[] }[] }>;

/**
 * Every colour of each picked style with its live stock per size and "Notify me" sign-ups (admin-only) — used by the
 * homepage editor and the lookbook library (LB-A10). One place, so both show the same numbers.
 */
export async function pickedStock(deps: CatalogAdminDeps, picked: ReadonlySet<string>, alerts?: AlertStore): Promise<{ stock: PickedStock; productTitles: Record<string, string> }> {
  const [records, onHand] = await Promise.all([deps.store.listRecords(), deps.store.onHand()]);
  const byId = new Map(records.map((r) => [r.id, r]));
  const styles: PickedStock = {};
  for (const id of picked) {
    const r = byId.get(id);
    if (!r) continue;
    const variants = records.filter((x) => x.styleId === r.styleId);
    styles[id] = {
      styleId: r.styleId,
      colours: variants.map((v) => ({
        id: v.id,
        colour: v.colour.name,
        sku: v.sku,
        status: v.status,
        soldOutHold: v.soldOutHold === true,
        demand: null,
        sizes: v.sizes.map((s) => ({ label: s.label, stock: Math.max(0, onHand.get(skuKey(v.id, s.label)) ?? s.stock) })),
      })),
    };
  }
  // "Notify me" sign-ups per colour (counts only) — the demand while a piece is on "Show as sold out".
  const colourIds = Object.values(styles).flatMap((s) => s.colours.map((c) => c.id));
  const demand = alerts && colourIds.length ? await demandFor(alerts, colourIds).catch(() => null) : null;
  if (demand) for (const s of Object.values(styles)) for (const c of s.colours) c.demand = demand[c.id] ?? null;
  return { stock: styles, productTitles: Object.fromEntries(records.filter((r) => picked.has(r.id)).map((r) => [r.id, r.title])) };
}

/**
 * LB-A3 / A2: every photo a lookbook uses exists in our media store, every figure is a real cut-out (whatever id a
 * tampered client sends — e.g. not a hero JPEG), and every picked product is in the catalogue. Shared by the homepage
 * save and the lookbook library save.
 */
export async function checkLookbookRefs(deps: CatalogAdminDeps, lookbooks: readonly StoredLookbook[]): Promise<void> {
  const media = [...new Set(lookbooks.flatMap((lb) => lb.looks.map((l) => /^\/api\/media\/(med_[a-f0-9]{32})$/.exec(l.image)?.[1]).filter((x): x is string => !!x)))];
  if (media.length) {
    const found = deps.media ? await deps.media.existing(media) : new Set<string>();
    if (media.some((id) => !found.has(id))) throw new ValidationError("A photo wasn't found — upload it again.");
  }
  for (const id of media) {
    const item = deps.media ? await deps.media.get(id) : null;
    if (!item || item.type !== "image/png") throw new ValidationError("A lookbook look needs a cut-out (PNG with a transparent background). Upload it as a cut-out.");
    if (item.bytes.length) {
      try {
        checkCutout(item.bytes, item);
      } catch (e) {
        throw new ValidationError(e instanceof Error ? `A lookbook look: ${e.message}` : "A lookbook look isn't a usable cut-out.");
      }
    }
  }
  const picked = [...new Set(lookbooks.flatMap((lb) => lb.looks.flatMap((l) => l.productIds)))];
  if (picked.length) {
    const known = new Set((await deps.store.listRecords()).map((r) => r.id));
    if (picked.some((id) => !known.has(id))) throw new ValidationError("A picked product isn't in the catalogue any more. Pick it again.");
  }
}

export async function homepageView(deps: CatalogAdminDeps, alerts?: AlertStore) {
  const docs = await deps.store.getDocs();
  const content = docs?.homepage ?? {};
  const { stock, productTitles } = await pickedStock(deps, new Set(productIdsOf(content)), alerts);
  return {
    /** Live stock of every colour of each picked product's style, its "Show as sold out" switch and sign-ups (admin-only). */
    stock,
    /** Titles of the picked products, for the editor's lists. */
    productTitles,
    /** LB-D3: library lookbooks the homepage lookbook can show (slug, title, status). */
    library: (docs?.lookbooks?.entries ?? []).map((e) => ({ slug: e.slug, title: e.draft.title, status: e.status })),
    revision: docs?.revision ?? 0,
    /** `LANDING_LAYOUT` on the server (used while the admin hasn't chosen); null = not set. */
    envLayout: envLandingLayout(),
    /** What the store shows right now (admin choice, else env, else full store). */
    liveLayout: landingLayout(content),
    /** What is saved (a missing part = the built-in content is shown). */
    content,
    /** What the store shows when a part isn't customised — the editor's starting point. */
    builtIn: builtInContent(MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE),
    builtInImages: BUILTIN_IMAGES,
    /** Built-in cut-out looks for the runway lookbook (placeholders). */
    lookbookImages: LOOKBOOK_IMAGES,
    /** LB-D4: look counts (consented visitors only, this server since it started; no personal data). */
    lookbookStats: await lookbookStats(),
    /** LB-A8: the sections each layout's lookbook may follow, in page order (labels for the editor). */
    lookbookAfter: {
      store: MOCK_HOMEPAGE.filter((b) => LOOKBOOK_AFTER_IDS.store.has(b.id)).map((b) => ({ id: b.id, label: sectionLabel(b) })),
      drop: MOCK_DROP_HOMEPAGE.filter((b) => LOOKBOOK_AFTER_IDS.drop.has(b.id)).map((b) => ({ id: b.id, label: sectionLabel(b) })),
    },
    /** Films built by scripts/build-brand-film.py, for the film band's picker. */
    films: FILM_IDS,
    limits: HOMEPAGE_LIMITS,
  };
}

export async function saveHomepage(deps: CatalogAdminDeps, body: unknown): Promise<{ revision: number; summary: Record<string, number | boolean> }> {
  const b = asObject(body);
  const expected = revisionOf(b.revision);
  const current = await deps.store.getDocs();
  const homepage: HomepageContent = parseHomepage(b, current?.homepage);
  const ids = mediaIdsOf(homepage);
  if (ids.length) {
    const found = deps.media ? await deps.media.existing(ids) : new Set<string>();
    if (ids.some((id) => !found.has(id))) throw new ValidationError("A photo wasn't found — upload it again.");
  }
  // LB-A3: a lookbook figure must be a real cut-out, whatever id a (tampered) client sends — e.g. not a hero JPEG.
  if (lookbookMediaIdsOf(homepage).length) await checkLookbookRefs(deps, [homepage.lookbook, homepage.drop?.lookbook].filter((x): x is StoredLookbook => !!x));
  // LB-D3: a homepage lookbook may only point at a lookbook that exists in the library.
  const slugs = new Set((current?.lookbooks?.entries ?? []).map((e) => e.slug));
  for (const lb of [homepage.lookbook, homepage.drop?.lookbook]) {
    if (lb?.source && !slugs.has(lb.source)) throw new ValidationError("The homepage lookbook points at a library lookbook that doesn't exist. Choose one from the list.");
  }
  const picked = productIdsOf(homepage);
  if (picked.length) {
    const known = new Set((await deps.store.listRecords()).map((r) => r.id));
    if (picked.some((id) => !known.has(id))) throw new ValidationError("A picked product isn't in the catalogue any more. Pick it again.");
  }
  const revision = await write(deps, current, { homepage }, expected);
  return {
    revision,
    summary: {
      layoutDrop: homepage.layout === "drop",
      dropSpotlights: homepage.drop?.spotlights?.length ?? -1,
      heroSlides: homepage.hero?.length ?? -1,
      campaign: homepage.campaign ? (homepage.campaign.enabled ? 1 : 0) : -1,
      seoLinks: homepage.seo ? homepage.seo.groups.reduce((n, g) => n + g.links.length, 0) : -1,
      ambassador: homepage.ambassador ? (homepage.ambassador.enabled ? homepage.ambassador.productIds.length : 0) : -1,
      limited: homepage.limited ? (homepage.limited.enabled ? homepage.limited.productIds.length : 0) : -1,
      film: homepage.film ? homepage.film.enabled : -1,
      dropFilm: homepage.drop?.film ? homepage.drop.film.enabled : -1,
      intro: homepage.intro ? homepage.intro.enabled : -1,
      dropIntro: homepage.drop?.intro ? homepage.drop.intro.enabled : -1,
      tapes: homepage.marquee ? homepage.marquee.enabled : -1,
      dropTapes: homepage.drop?.marquee ? homepage.drop.marquee.enabled : -1,
      lookbook: homepage.lookbook ? (homepage.lookbook.enabled ? homepage.lookbook.looks.length : 0) : -1,
      dropLookbook: homepage.drop?.lookbook ? (homepage.drop.lookbook.enabled ? homepage.drop.lookbook.looks.length : 0) : -1,
    },
  };
}
