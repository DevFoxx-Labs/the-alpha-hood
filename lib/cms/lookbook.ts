import type { Product } from "@/lib/commerce/types";
import { formatINR } from "@/lib/format";
import { ratingChip } from "@/lib/reviews/chip";
import type { HomeBlock } from "./types";

/**
 * Runway lookbook (`runway_lookbook`) on the storefront: each look's rail pieces from the real catalogue — name,
 * price (server-formatted from integer paise), product page, photo, live stock and rating. Client code only displays
 * what comes from here; Add to bag goes through the server cart, which prices every line itself.
 */
export type LookbookBlock = Extract<HomeBlock, { type: "runway_lookbook" }>;

/** Units at or below which a piece shows "Only N left" (same rule as product cards and the size picker). */
export const LOOKBOOK_LOW_STOCK_AT = 3;

export interface LookbookPiece {
  id: string;
  name: string;
  /** Formatted on the server, e.g. "₹1,299". */
  price: string;
  href: string;
  /** Product photo; null = a crop of the look's own cut-out. */
  image: string | null;
  /** LB-A2: the admin's slice of the look for this piece (used when there is no product photo); null = automatic. */
  crop: { top: number; bottom: number; x: number } | null;
  /** LB-B5: units left across sizes (real stock). */
  left: number;
  /** LB-B5: what the card says about stock; null = nothing. */
  stock: { label: string; tone: "urgent" | "muted" } | null;
  /** LB-C2: "4.6 ★ (12)" with enough reviews; null = none. */
  rating: { text: string; label: string } | null;
  /** LB-C3: "Hand-signed · Edition of 100" — only from the drop's own spotlight claims; null = none. */
  badge: string | null;
  /** LB-B6: the style's colours (each its own product page); fewer than 2 = none shown. */
  colours: { name: string; hex: string; href: string }[];
  /** LB-B7: the dot on the figure for this piece (fractions); null = none. */
  hotspot: { x: number; y: number } | null;
  /** LB-B2 / B3: the product for quick add (sizes, photo for the bag toast). The cart API prices it on the server. */
  product: Product;
}

export interface ResolvedLook {
  /** The number shown on the stage ("Look 21") — also the share link's `?look=`. */
  number: number;
  src: string;
  alt: string;
  /** LB-A5: name and styling note; null = none. */
  name: string | null;
  story: string | null;
  /** "Shop the look" target; null = no button. */
  href: string | null;
  /** LB-C1: "Model is 6'0" · wears M"; null = none. */
  model: string | null;
  pieces: LookbookPiece[];
}

/** At most this many colour swatches on a rail card. */
const MAX_SWATCHES = 5;

/** LB-B6: the style's colours that have their own page (#rrggbb only), at most MAX_SWATCHES; < 2 = none. */
export function colourLinks(p: Pick<Product, "colours">): LookbookPiece["colours"] {
  const out = (p.colours ?? [])
    .filter((c): c is typeof c & { handle: string } => !!c.handle && /^[a-z0-9-]{1,120}$/.test(c.handle) && /^#[0-9a-fA-F]{6}$/.test(c.hex))
    .slice(0, MAX_SWATCHES)
    .map((c) => ({ name: c.name, hex: c.hex, href: `/products/${c.handle}` }));
  return out.length >= 2 ? out : [];
}

/**
 * LB-C3: the drop's real claims per product id — from its spotlight blocks (signed by, edition size), for every colour
 * of each spotlight's style. Never invented: a piece that isn't a spotlight piece gets no badge.
 */
export function dropBadges(spotlights: { signedBy: string | null; editionSize: number | null; productIds: string[] }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of spotlights) {
    const parts = [s.signedBy ? "Hand-signed" : null, s.editionSize ? `Edition of ${s.editionSize.toLocaleString("en-IN")}` : null].filter(Boolean);
    if (!parts.length) continue;
    for (const id of s.productIds) out.set(id, parts.join(" · "));
  }
  return out;
}

/** Puts the drop's badges on the lookbook pieces that are spotlight pieces. */
export function withBadges(looks: ResolvedLook[], badges: ReadonlyMap<string, string>): ResolvedLook[] {
  if (!badges.size) return looks;
  return looks.map((l) => ({ ...l, pieces: l.pieces.map((p) => ({ ...p, badge: badges.get(p.id) ?? null })) }));
}

/** Built-in demo: two pieces per look from the pool, so the rail can be seen before the admin picks any. */
const DEMO_PIECES_PER_LOOK = 2;

export function stockLine(left: number): LookbookPiece["stock"] {
  if (left <= 0) return { label: "Sold out · Notify me", tone: "muted" };
  if (left <= LOOKBOOK_LOW_STOCK_AT) return { label: `Only ${left} left`, tone: "urgent" };
  return null;
}

export function resolveLookbook(block: LookbookBlock, byId: ReadonlyMap<string, Product>, demoPool: readonly Product[] = []): ResolvedLook[] {
  return block.looks.map((look, i) => {
    const piece = (p: Product): LookbookPiece => {
      const left = p.sizes.reduce((n, s) => n + Math.max(0, s.stock), 0);
      return {
        id: p.id,
        name: p.title,
        price: formatINR(p.price),
        href: `/products/${p.handle}`,
        image: block.railImage === "product" ? (p.images.find((im) => !!im.url)?.url ?? null) : null,
        crop: look.crops?.[p.id] ?? null,
        left,
        stock: stockLine(left),
        rating: ratingChip(p.rating),
        badge: null,
        colours: colourLinks(p),
        hotspot: look.hotspots?.[p.id] ?? null,
        product: p,
      };
    };
    // Admin's picks, in their order; picks that are gone / archived drop out.
    let products = look.productIds.map((id) => byId.get(id)).filter((p): p is Product => !!p);
    if (products.length === 0 && look.productIds.length === 0 && demoPool.length) {
      const n = Math.min(DEMO_PIECES_PER_LOOK, demoPool.length);
      products = Array.from({ length: n }, (_, j) => demoPool[(i * DEMO_PIECES_PER_LOOK + j) % demoPool.length]);
    }
    const pieces = products.map(piece);
    const model = look.model ? `Model is ${look.model.height} · wears ${look.model.size}` : null;
    return {
      number: block.firstNumber + i,
      src: look.image,
      alt: look.alt,
      name: look.name || null,
      story: look.story || null,
      href: look.href ?? pieces[0]?.href ?? null,
      model,
      pieces,
    };
  });
}

/** D1: the look a share link points at (`?look=21` = the look numbered 21), or null when it isn't on the page. */
export function lookIndexFromParam(param: string | null | undefined, firstNumber: number, count: number): number | null {
  if (!param || !/^\d{1,4}$/.test(param)) return null;
  const i = Number(param) - firstNumber;
  return i >= 0 && i < count ? i : null;
}
