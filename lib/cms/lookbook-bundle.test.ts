import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadCartView, priceLines } from "@/lib/cart/service";
import { quote, placeOrder, type CheckoutDeps } from "@/lib/checkout/service";
import { parseAddress } from "@/lib/checkout/address";
import { createMockAdapter } from "@/lib/commerce/mock";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { createKeyedLock } from "@/lib/concurrency/lock";
import { createMemoryCustomerStore } from "@/lib/customers/store";
import { createMemoryOrderStore } from "@/lib/orders/store";
import { createDemoGateway } from "@/lib/payments/gateway";
import { priceCart } from "@/lib/pricing/price-cart";
import type { Look } from "@/lib/promotions/looks";
import { createMockShipping } from "@/lib/shipping";
import { builtInContent, LOOKBOOK_IMAGES, parseLookbook, type StoredLookbook } from "./homepage";
import { effectivePercent, LOOK_BUNDLE_DEFAULT_PERCENT, LOOK_BUNDLE_MAX_PERCENT, lookbookBundleLooks, lookbookBundlesEnabled } from "./lookbook-bundle";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "./mock-home";

/**
 * LB-B4 "buy the whole look" discount — High tier (money). Validation, the kill switch, server pricing, the channel
 * rule and the race between what the shopper saw and what is charged. One test per abuse case.
 */
const live = vi.hoisted(() => ({ looks: [] as Look[] }));
vi.mock("./lookbook-bundle-live", () => ({ currentLookbookBundles: vi.fn(async () => live.looks) }));

const ON = { LOOKBOOK_BUNDLES_ENABLED: "true" };
const base = builtInContent(MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE);
const [a, b] = MOCK_PRODUCTS.filter((p) => p.price >= 100_000 && p.sizes.some((s) => s.stock >= 5)).slice(0, 2);
const sizeOf = (p: typeof a) => p.sizes.find((s) => s.stock >= 5)!.label;
const look = (over: Record<string, unknown> = {}) => ({ image: LOOKBOOK_IMAGES[0], alt: "A look", productIds: [a.id, b.id], href: null, ...over });
const lookbook = (over: Record<string, unknown> = {}): StoredLookbook =>
  parseLookbook({ ...base.lookbook, firstNumber: 21, looks: [look(), look({ productIds: [a.id] })], bundle: { enabled: true, defaultPercent: 10 }, ...over });

describe("LB-B4 validation (server side)", () => {
  it("the owner's default is 20%; whole numbers 0–50 (safety cap in code, same as the engine)", () => {
    expect(LOOK_BUNDLE_DEFAULT_PERCENT).toBe(20);
    expect(LOOK_BUNDLE_MAX_PERCENT).toBe(50);
    expect(lookbook().bundle).toEqual({ enabled: true, defaultPercent: 10 });
    // Switched on without a default → the owner's 20%.
    expect(lookbook({ bundle: { enabled: true } }).bundle).toEqual({ enabled: true, defaultPercent: 20 });
    expect(lookbook({ bundle: { enabled: true, defaultPercent: 0 } }).bundle?.defaultPercent).toBe(0);
    expect(lookbook({ looks: [look({ bundlePercent: 35 }), look()] }).looks[0].bundlePercent).toBe(35);
    expect(lookbook({ looks: [look({ bundlePercent: 50 }), look()] }).looks[0].bundlePercent).toBe(50);
    expect(lookbook({ looks: [look({ bundlePercent: null }), look()] }).looks[0]).not.toHaveProperty("bundlePercent");
    for (const bad of [51, 90, 100, -1, 12.5, "10", Number.NaN, Infinity]) {
      expect(() => lookbook({ looks: [look({ bundlePercent: bad }), look()] }), String(bad)).toThrow(/0 to 50%/);
      expect(() => lookbook({ bundle: { enabled: true, defaultPercent: bad } }), String(bad)).toThrow(/0 to 50%/);
    }
    expect(() => lookbook({ bundle: { enabled: true, defaultPercent: 10, max: 90 } })).toThrow();
    expect(lookbook({ bundle: { enabled: "yes", defaultPercent: 10 } }).bundle?.enabled).toBe(false); // only literal true
  });

  it("a look's own % wins, else the default; 0 = none; anything out of range counts as 0", () => {
    expect(effectivePercent(15, 10)).toBe(15);
    expect(effectivePercent(null, 10)).toBe(10);
    expect(effectivePercent(undefined, 10)).toBe(10);
    expect(effectivePercent(0, 10)).toBe(0);
    expect(effectivePercent(null, undefined)).toBe(0);
    expect(effectivePercent(50, 10)).toBe(50);
    expect(effectivePercent(51, 10)).toBe(0);
    expect(effectivePercent(null, 20)).toBe(20);
    expect(effectivePercent(9.5, 10)).toBe(0);
  });
});

describe("LB-B4 kill switch + which looks get an offer", () => {
  it("fails closed: only LOOKBOOK_BUNDLES_ENABLED exactly \"true\"", () => {
    for (const v of [undefined, "", "TRUE", "1", "yes", "true "]) {
      expect(lookbookBundlesEnabled({ LOOKBOOK_BUNDLES_ENABLED: v }), String(v)).toBe(false);
      expect(lookbookBundleLooks(lookbook(), "store", { LOOKBOOK_BUNDLES_ENABLED: v })).toEqual([]);
    }
    expect(lookbookBundlesEnabled(ON)).toBe(true);
  });

  it("only a customised, switched-on lookbook with the discount on; 2+ pieces; % ≥ 1; web only; schedule kept", () => {
    expect(lookbookBundleLooks(null, "store", ON)).toEqual([]); // built-in demo never discounts
    expect(lookbookBundleLooks(lookbook({ enabled: false }), "store", ON)).toEqual([]);
    expect(lookbookBundleLooks(lookbook({ bundle: { enabled: false, defaultPercent: 10 } }), "store", ON)).toEqual([]);
    const offers = lookbookBundleLooks(lookbook({ startsAt: "2026-12-01T00:00:00Z", endsAt: "2026-12-31T00:00:00Z" }), "drop", ON);
    expect(offers).toHaveLength(1); // the one-piece look gets none
    expect(offers[0]).toMatchObject({ id: "lookbook-drop-21", percent: 10, productIds: [a.id, b.id], channels: ["web"], startsAt: "2026-12-01T00:00:00.000Z" });
    expect(lookbookBundleLooks(lookbook({ looks: [look({ bundlePercent: 0 }), look({ productIds: [a.id] })] }), "store", ON)).toEqual([]);
    expect(lookbookBundleLooks(lookbook({ looks: [look({ bundlePercent: 18 }), look()] }), "store", ON)[0].percent).toBe(18);
  });
});

describe("LB-B4 pricing on the server", () => {
  const offer = (percent: number) => lookbookBundleLooks(lookbook({ looks: [look({ bundlePercent: percent }), look()] }), "store", ON);
  const line = (p: typeof a, quantity = 1) => ({ lineId: `l-${p.id}`, productId: p.id, category: p.category, quantity, unitPrice: p.price, unitMrp: p.mrp });

  it("every piece in the bag → one unit of each gets the % off (integer paise); a missing piece → nothing", () => {
    const full = priceCart({ lines: [line(a), line(b)], rules: { looks: offer(10) }, now: new Date("2026-12-04T00:00:00Z") });
    expect(full.lookDiscount).toBe(Math.floor(a.price * 0.1) + Math.floor(b.price * 0.1));
    expect(full.looks.map((l) => l.lookId)).toEqual(["lookbook-store-21"]);
    expect(Number.isInteger(full.total)).toBe(true);
    expect(priceCart({ lines: [line(a)], rules: { looks: offer(10) } }).lookDiscount).toBe(0);
    // Two of a piece: only one unit is discounted (combos off here — a combo takes its units first, by design).
    expect(priceCart({ lines: [line(a, 2), line(b)], rules: { looks: offer(10), combos: [] } }).lookDiscount).toBe(full.lookDiscount);
  });

  it("not at the store counter (web only)", () => {
    const pos = priceCart({ lines: [line(a), line(b)], rules: { looks: offer(10) }, channel: "pos", storeState: "Maharashtra" });
    expect(pos.lookDiscount).toBe(0);
  });

  it("priceLines adds the lookbook offers to the built-in ones; without them, full price", () => {
    const view = [a, b].map((p) => ({ id: `l-${p.id}`, productId: p.id, category: p.category, quantity: 1, price: p.price, mrp: p.mrp })) as never;
    expect(priceLines(view, null, {}).lookDiscount).toBe(0);
    expect(priceLines(view, null, { looks: offer(20) }).lookDiscount).toBe(Math.floor(a.price * 0.2) + Math.floor(b.price * 0.2));
    // At the safety cap the engine still applies it; nothing above it ever reaches the engine.
    expect(priceLines(view, null, { looks: offer(50) }).lookDiscount).toBe(Math.floor(a.price * 0.5) + Math.floor(b.price * 0.5));
  });
});

describe("LB-B4 cart + checkout: what the shopper saw is what is charged", () => {
  const NOW = new Date("2026-12-04T05:00:00Z");
  function setup() {
    const deps: CheckoutDeps = {
      commerce: createMockAdapter(),
      customers: createMemoryCustomerStore(),
      orders: createMemoryOrderStore(),
      gateway: createDemoGateway("test-secret-test-secret-test-secret!!"),
      shipping: createMockShipping(),
      locks: createKeyedLock(),
      env: { CHECKOUT_ENABLED: "true", NODE_ENV: "test" },
    };
    return deps;
  }
  async function buyer(deps: CheckoutDeps) {
    const { customer } = await deps.customers.findOrCreateByPhone("+919812345678");
    const address = await deps.customers.addAddress(customer.id, parseAddress({ name: "Test Buyer", phone: "9812345678", pincode: "411045", line1: "Flat 12, Shanti Apartments, Baner Road", line2: "Baner", landmark: "Near Balewadi High Street", city: "Pune", state: "Maharashtra", type: "home" }));
    const cart = await deps.commerce.cart.create();
    for (const p of [a, b]) await deps.commerce.cart.addLine(cart.id, { productId: p.id, size: sizeOf(p), quantity: 1 });
    return { customer, address, cartId: cart.id };
  }
  const placeWith = (deps: CheckoutDeps, x: Awaited<ReturnType<typeof buyer>>, expectedTotal: number) =>
    placeOrder(deps, { customerId: x.customer.id, cartId: x.cartId, addressId: x.address.id, speed: "standard", payment: "upi", idempotencyKey: crypto.randomUUID(), expectedTotal, now: NOW });
  const offerAt = (percent: number) => lookbookBundleLooks(lookbook({ looks: [look({ bundlePercent: percent }), look()] }), "store", ON);

  beforeEach(() => {
    live.looks = [];
  });

  it("the bag view and the checkout quote carry the same offer", async () => {
    const deps = setup();
    const x = await buyer(deps);
    live.looks = offerAt(10);
    const view = await loadCartView(x.cartId, { now: NOW }, deps.commerce);
    expect(view.pricing.lookDiscount).toBeGreaterThan(0);
    const q = await quote(deps, { customerId: x.customer.id, cartId: x.cartId, addressId: x.address.id, speed: "standard", payment: "upi", now: NOW });
    expect(q.pricing.lookDiscount).toBe(view.pricing.lookDiscount);
    const order = await placeWith(deps, x, q.pricing.total);
    expect(order).toBeTruthy();
  });

  it("race: the discount changes (or the kill switch goes off) between the quote and paying → 409 total_changed", async () => {
    for (const after of [offerAt(20), [] as Look[]]) {
      const deps = setup();
      const x = await buyer(deps);
      live.looks = offerAt(10);
      const q = await quote(deps, { customerId: x.customer.id, cartId: x.cartId, addressId: x.address.id, speed: "standard", payment: "upi", now: NOW });
      live.looks = after;
      await expect(placeWith(deps, x, q.pricing.total)).rejects.toMatchObject({ code: "total_changed", status: 409 });
    }
  });

  it("race: two orders placed at the same moment are each priced on the server; a tampered total is refused", async () => {
    const deps = setup();
    live.looks = offerAt(10);
    const x = await buyer(deps);
    const q = await quote(deps, { customerId: x.customer.id, cartId: x.cartId, addressId: x.address.id, speed: "standard", payment: "upi", now: NOW });
    await expect(placeWith(deps, x, q.pricing.total - 10_000)).rejects.toMatchObject({ code: "total_changed" });
    const results = await Promise.allSettled([placeWith(deps, x, q.pricing.total), placeWith(deps, x, q.pricing.total)]);
    // The customer lock serialises them; whatever is placed is charged the server's total — never a cheaper one.
    const ok = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of ok) {
      const order = await deps.orders.get(r.orderNumber);
      expect(order?.pricing.total).toBe(q.pricing.total);
      expect(order?.pricing.lookDiscount).toBe(q.pricing.lookDiscount);
    }
  });
});
