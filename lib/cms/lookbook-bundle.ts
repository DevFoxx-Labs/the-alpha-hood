import type { Env } from "@/lib/mock-guard";
import type { Look } from "@/lib/promotions/looks";
import type { HomepageContent, LandingLayout, StoredLookbook } from "./homepage";

/**
 * LB-B4 "Buy the whole look" discount — the one place its rules live (cart, checkout and the storefront all ask here).
 *
 * - The admin sets a **default %** for the lookbook and, optionally, **a % per look** (Admin → Homepage → Runway
 *   lookbook). A look's own % wins; otherwise the default applies. 0 = no discount for that look.
 * - The default starts at {@link LOOK_BUNDLE_DEFAULT_PERCENT}% when the admin switches the discount on (the owner's
 *   default; the admin can change it). Whole numbers from 0 to {@link LOOK_BUNDLE_MAX_PERCENT}.
 * - Kill switch: `LOOKBOOK_BUNDLES_ENABLED` must be exactly "true" (Admin → Settings → Lookbook). Off, missing or
 *   anything else = no lookbook discount anywhere (fail closed), even if looks have a % saved.
 * - Only the live layout's lookbook, only when the admin has customised it (the built-in demo never discounts), only
 *   while the lookbook is switched on and inside its schedule, only looks with 2+ pieces, web only (not the counter).
 * - Pricing itself is the existing Shop-the-Look engine (`applyLooks`, lib/promotions/looks.ts): when the bag holds
 *   one of every piece of a look, one unit of each gets the % off, after automatic discounts, integer paise (floor),
 *   a line belongs to at most one look, combo units excluded. The server prices every line; the client sends no amount.
 */
/**
 * Safety cap in code (not in the admin), so a typo or a compromised admin account can't give 90% off. Same as the
 * Shop-the-Look engine's own limit (`applyLooks` skips anything above 50%).
 */
export const LOOK_BUNDLE_MAX_PERCENT = 50;

/** The default % a lookbook starts with when the admin switches the discount on (owner, 5 Dec 2026). */
export const LOOK_BUNDLE_DEFAULT_PERCENT = 20;

export const lookbookBundlesEnabled = (env: Env = process.env) => env.LOOKBOOK_BUNDLES_ENABLED === "true";

/** The % a look gets: its own, else the default; anything outside 0–cap (or not a whole number) counts as 0. */
export function effectivePercent(lookPercent: number | null | undefined, defaultPercent: number | null | undefined): number {
  const p = lookPercent ?? defaultPercent ?? 0;
  return Number.isSafeInteger(p) && p >= 0 && p <= LOOK_BUNDLE_MAX_PERCENT ? p : 0;
}

/** The live layout's lookbook content, if the admin has customised it (null = built-in demo / none). */
export function liveLookbook(content: HomepageContent | null | undefined, layout: LandingLayout): StoredLookbook | null {
  const lb = layout === "drop" ? content?.drop?.lookbook : content?.lookbook;
  return lb ?? null;
}

/**
 * Shop-the-Look offers for the lookbook's looks (empty when switched off anywhere along the way).
 * `key` names where the lookbook lives: "store" / "drop" (the homepage layouts) or "lb-<slug>" (a library page). Offer
 * ids are `lookbook-<key>-<look number>`, the same ids the storefront uses to show the %.
 */
export function lookbookBundleLooks(lookbook: StoredLookbook | null, key: LandingLayout | `lb-${string}`, env: Env = process.env): Look[] {
  if (!lookbookBundlesEnabled(env) || !lookbook || !lookbook.enabled || !lookbook.bundle?.enabled) return [];
  const out: Look[] = [];
  lookbook.looks.forEach((look, i) => {
    const percent = effectivePercent(look.bundlePercent, lookbook.bundle?.defaultPercent);
    const ids = [...new Set(look.productIds)];
    if (percent < 1 || ids.length < 2) return;
    const number = lookbook.firstNumber + i;
    out.push({
      id: `lookbook-${key}-${number}`,
      channels: ["web"],
      title: `Look ${number}${look.name ? ` — ${look.name}` : ""}`,
      percent,
      productIds: ids,
      hotspots: [],
      placeholder: { fill: "#f4f4f2", look: { top: "#151515", bottom: "#151515" } },
      ...(lookbook.startsAt ? { startsAt: lookbook.startsAt } : {}),
      ...(lookbook.endsAt ? { endsAt: lookbook.endsAt } : {}),
    });
  });
  return out;
}
