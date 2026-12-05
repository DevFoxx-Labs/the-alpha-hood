import { commerce } from "@/lib/commerce";
import type { CartLine, CommerceAdapter, Product, SizeOption } from "@/lib/commerce/types";
import type { Paise } from "@/lib/format";
import { priceCart, type PaymentMethod, type PriceBreakdown } from "@/lib/pricing/price-cart";
import { DEMO_COUPONS, isCouponLive, type Coupon } from "@/lib/promotions/coupons";
import { lookupCoupon } from "@/lib/promotions/lookup";
import { type Look, LOOKS } from "@/lib/promotions/looks";
import { currentLookbookBundles } from "@/lib/cms/lookbook-bundle-live";

/**
 * Bag service (CART-01/02/05): the one place a cart is read, validated and priced. Used by the bag,
 * mini-cart, checkout quote and order placement, so they can never disagree.
 */
export type LineStatus = "ok" | "price_changed" | "quantity_reduced" | "unavailable";

export interface CartLineView extends CartLine {
  status: LineStatus;
  /** Price before the change, when status = price_changed. */
  previousPrice?: Paise;
  /** Units available now for this size (capped at the per-SKU limit). */
  available: number;
  sizes: SizeOption[];
  category: string;
  subcategory?: string;
  gstClass?: Product["gstClass"];
  hsn?: string;
}

export interface CartView {
  id: string | null;
  lines: CartLineView[];
  couponCode: string | null;
  pricing: PriceBreakdown;
  /** True when any line needs the shopper's attention before checkout. */
  hasIssues: boolean;
  /** Lines that can be bought (status ≠ unavailable). */
  purchasable: CartLineView[];
  /**
   * LB-B4: the lookbook's "buy the whole look" offers this view was priced with. Checkout prices with the same list,
   * so the quote and the order agree; a change in between makes place() refuse with "total changed".
   */
  looks: Look[];
}

export interface PricingContext {
  payment?: PaymentMethod | null;
  speed?: "standard" | "express";
  expressFee?: Paise | null;
  shipState?: string | null;
  /** M7c click & collect: no shipping fee; GST of the store's state. */
  collect?: boolean;
  customer?: { orderCount: number; couponUses: Record<string, number> } | null;
  now?: Date;
  /** LB-B4: lookbook offers, added to the built-in Shop-the-Look offers. Absent = none. */
  looks?: Look[];
}

const EMPTY = (ctx: PricingContext): CartView => ({
  id: null,
  lines: [],
  couponCode: null,
  pricing: priceCart({ lines: [], now: ctx.now }),
  hasIssues: false,
  purchasable: [],
  looks: [],
});

/**
 * Loads a cart, re-validates every line against the catalogue and live stock (price changes are adopted and
 * flagged; quantities clamped; sold-out lines flagged unavailable), then prices it.
 */
export async function loadCartView(
  cartId: string | null | undefined,
  ctx: PricingContext = {},
  adapter: CommerceAdapter = commerce,
): Promise<CartView> {
  if (!cartId) return EMPTY(ctx);
  let cart = await adapter.cart.get(cartId);
  if (!cart) return EMPTY(ctx);
  // LB-B4: the lookbook offers live right now (kill switch + schedule checked inside), unless the caller passed them.
  const looks = ctx.looks ?? (await currentLookbookBundles());
  ctx = { ...ctx, looks };

  const products = new Map<string, Product | null>();
  for (const id of new Set(cart.lines.map((l) => l.productId))) products.set(id, await adapter.getProductById(id));
  const productById = (id: string) => products.get(id) ?? undefined;

  const flags = new Map<string, { status: LineStatus; previousPrice?: Paise; available: number }>();
  for (const line of cart.lines) {
    const product = productById(line.productId);
    const available = product ? Math.min(await adapter.inventory.available(line.productId, line.size, ctx.now), 5) : 0;
    if (!product || available === 0) {
      flags.set(line.id, { status: "unavailable", available: 0 });
      continue;
    }
    const priceChanged = product.price !== line.price || product.mrp !== line.mrp;
    const reduce = line.quantity > available;
    if (priceChanged || reduce) {
      cart = await adapter.cart.refreshLine(cart.id, line.id, { quantity: Math.min(line.quantity, available) });
    }
    flags.set(line.id, {
      status: reduce ? "quantity_reduced" : priceChanged ? "price_changed" : "ok",
      previousPrice: priceChanged ? line.price : undefined,
      available,
    });
  }

  const lines: CartLineView[] = cart.lines.map((l) => {
    const product = productById(l.productId);
    const f = flags.get(l.id) ?? { status: "ok" as const, available: 0 };
    return {
      ...l,
      handle: l.handle ?? product?.handle,
      status: f.status,
      previousPrice: f.previousPrice,
      available: f.available,
      sizes: product?.sizes ?? [],
      category: product?.category ?? "",
      subcategory: product?.subcategory,
      gstClass: product?.gstClass,
      hsn: product?.hsn,
    };
  });
  const purchasable = lines.filter((l) => l.status !== "unavailable");
  const coupon = cart.couponCode ? await lookupCoupon(cart.couponCode) : null;

  return {
    id: cart.id,
    lines,
    couponCode: cart.couponCode ?? null,
    pricing: priceLines(purchasable, coupon, ctx),
    hasIssues: lines.some((l) => l.status !== "ok"),
    purchasable,
    looks,
  };
}

export function priceLines(lines: CartLineView[], coupon: Coupon | null, ctx: PricingContext): PriceBreakdown {
  return priceCart({
    lines: lines.map((l) => ({
      lineId: l.id,
      productId: l.productId,
      category: l.category,
      subcategory: l.subcategory,
      gstClass: l.gstClass,
      hsn: l.hsn,
      quantity: l.quantity,
      unitPrice: l.price,
      unitMrp: l.mrp,
    })),
    coupon,
    payment: ctx.payment,
    speed: ctx.speed,
    expressFee: ctx.expressFee,
    shipState: ctx.shipState,
    collect: ctx.collect,
    customer: ctx.customer,
    now: ctx.now,
    // Built-in Shop-the-Look offers first, then the lookbook's (a line belongs to at most one look).
    ...(ctx.looks?.length ? { rules: { looks: [...LOOKS, ...ctx.looks] } } : {}),
  });
}

/** "View all offers" (CART-02): every live coupon with its saving or the reason it doesn't apply. */
export function listOffers(view: CartView, ctx: PricingContext = {}, extra: Coupon | null = null) {
  const now = ctx.now ?? new Date();
  const list = DEMO_COUPONS.filter((c) => isCouponLive(c, now));
  if (extra && !list.some((c) => c.code === extra.code)) list.push(extra);
  return list.map((c) => {
    const p = priceLines(view.purchasable, c, { ...ctx, looks: view.looks });
    return {
      code: c.code,
      description: c.description,
      ok: p.coupon?.ok ?? false,
      saving: p.coupon?.discount ?? 0,
      reason: p.coupon?.ok ? (p.coupon.provisional ?? null) : (p.coupon?.reason ?? null),
    };
  });
}

/** Strips server-only detail before sending a view to the browser. */
export function publicCartView(view: CartView) {
  return {
    lines: view.lines.map((l) => ({
      id: l.id,
      productId: l.productId,
      handle: l.handle,
      title: l.title,
      colour: l.colour,
      size: l.size,
      quantity: l.quantity,
      price: l.price,
      mrp: l.mrp,
      image: l.image,
      status: l.status,
      previousPrice: l.previousPrice,
      available: l.available,
      sizes: l.sizes.map((s) => ({ label: s.label, stock: s.stock > 0 ? 1 : 0 })),
    })),
    couponCode: view.couponCode,
    pricing: view.pricing,
    hasIssues: view.hasIssues,
  };
}

export type PublicCartView = ReturnType<typeof publicCartView>;

/** LB-B3: at most this many pieces in one "Add the look". */
export const MAX_BATCH_LINES = 4;

/**
 * LB-B3 "Add the look" — all or nothing: adds each line through the normal adapter (same stock and quantity rules,
 * the price always from the catalogue), and if any line is refused, puts the bag back as it was (new lines removed,
 * raised quantities restored) and throws that line's error. Returns the cart id.
 */
export async function addLinesAtomic(adapter: CommerceAdapter, cartId: string, items: { productId: string; size: string; quantity: number }[]): Promise<string> {
  const before = await adapter.cart.get(cartId);
  const had = new Map((before?.lines ?? []).map((l) => [l.id, l.quantity]));
  try {
    for (const item of items) await adapter.cart.addLine(cartId, item);
    return cartId;
  } catch (error) {
    // Undo: remove lines that are new, restore quantities that went up. Best-effort per line; the original error wins.
    const now = await adapter.cart.get(cartId).catch(() => null);
    for (const l of now?.lines ?? []) {
      const was = had.get(l.id);
      try {
        if (was === undefined) await adapter.cart.removeLine(cartId, l.id);
        else if (l.quantity !== was) await adapter.cart.updateLine(cartId, l.id, { quantity: was });
      } catch {
        // keep undoing the others
      }
    }
    throw error;
  }
}
