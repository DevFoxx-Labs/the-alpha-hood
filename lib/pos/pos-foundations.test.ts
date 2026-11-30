import { describe, expect, it } from "vitest";
import { orderChannel } from "@/lib/orders/store";
import { priceCart, type PricingLineInput } from "@/lib/pricing/price-cart";
import type { Coupon } from "@/lib/promotions/coupons";
import type { Combo } from "@/lib/promotions/combos";
import { canApprove, discountLimitBp, discountNeedsApproval, posCan, type StoreAssignment } from "./permissions";

/** POS-M0 invariants: store-scoped permissions, approvals, and the shared price engine on the "pos" channel. */
const line = (over: Partial<PricingLineInput> = {}): PricingLineInput => ({ lineId: "l1", productId: "p1", category: "t-shirts", quantity: 1, unitPrice: 99_900, unitMrp: 129_900, ...over });

describe("POS roles: store-scoped (POS.md §1)", () => {
  const anita: StoreAssignment[] = [{ storeCode: "MUM-01", role: "pos_cashier" }];
  const ravi: StoreAssignment[] = [
    { storeCode: "MUM-01", role: "store_lead" },
    { storeCode: "PUN-01", role: "pos_associate" },
  ];

  it("a permission counts only at the store the person is assigned to", () => {
    expect(posCan(anita, "MUM-01", "pos.tender")).toBe(true);
    expect(posCan(anita, "PUN-01", "pos.tender")).toBe(false); // store A staff on store B
    expect(posCan(anita, "MUM-01", "pos.void")).toBe(false);
    expect(posCan(ravi, "MUM-01", "pos.approve")).toBe(true);
    expect(posCan(ravi, "PUN-01", "pos.approve")).toBe(false); // lead at one store, associate at another
    expect(posCan([], "MUM-01", "pos.lookup")).toBe(false);
    expect(posCan([{ storeCode: "MUM-01", role: "owner" as never }], "MUM-01", "pos.lookup")).toBe(false); // unknown role
  });

  it("discount limits: cashier 0, lead 10%; above the limit needs a second person, never yourself", () => {
    expect(discountLimitBp(anita, "MUM-01")).toBe(0);
    expect(discountLimitBp(ravi, "MUM-01")).toBe(1_000);
    expect(discountLimitBp(ravi, "PUN-01")).toBe(0);
    expect(discountNeedsApproval(10_000, 100_000, 1_000)).toBe(false); // exactly 10%
    expect(discountNeedsApproval(10_001, 100_000, 1_000)).toBe(true);
    expect(discountNeedsApproval(1, 100_000, 0)).toBe(true);
    expect(discountNeedsApproval(-5, 100_000, 1_000)).toBe(true); // nonsense input → approval, never a pass
    expect(canApprove({ id: "ravi", assignments: ravi }, "anita", "MUM-01")).toBe(true);
    expect(canApprove({ id: "ravi", assignments: ravi }, "ravi", "MUM-01")).toBe(false); // self-approval
    expect(canApprove({ id: "anita", assignments: anita }, "x", "MUM-01")).toBe(false);
  });
});

describe("One price engine, two channels (POS.md SALE-03/04)", () => {
  const coupon = (over: Partial<Coupon> = {}): Coupon => ({ code: "SAVE10", kind: "percent", value: 10, minCart: 0, description: "10%", ...over });

  it("web is unchanged; pos has no shipping / COD / express / prepaid offer and is always CGST + SGST", () => {
    const small = [line({ unitPrice: 49_900, unitMrp: 59_900 })];
    const web = priceCart({ lines: small, payment: "cod", shipState: "Karnataka" });
    const webDefault = priceCart({ channel: "web", lines: small, payment: "cod", shipState: "Karnataka" });
    expect(webDefault).toEqual(web);
    expect(web.codFee).toBeGreaterThan(0);
    const pos = priceCart({ channel: "pos", storeState: "Karnataka", lines: small, payment: "upi", speed: "express", expressFee: 9_900 });
    expect([pos.shipping, pos.codFee, pos.expressFee, pos.prepaidDiscount, pos.freeShippingRemaining]).toEqual([0, 0, 0, 0, 0]);
    expect(pos.total).toBe(pos.goodsTotal);
    expect(pos.gst.igst).toBe(0);
    expect(pos.gst.cgst + pos.gst.sgst).toBe(pos.gst.total);
    expect(() => priceCart({ channel: "pos", lines: small })).toThrow(); // place of supply is required
  });

  it("promotions run only on their channels; absent = both", () => {
    const both = priceCart({ channel: "pos", storeState: "Maharashtra", lines: [line()], coupon: coupon() });
    expect(both.coupon).toMatchObject({ ok: true });
    const webOnly = priceCart({ channel: "pos", storeState: "Maharashtra", lines: [line()], coupon: coupon({ channels: ["web"] }) });
    expect(webOnly.coupon).toMatchObject({ ok: false, discount: 0, reason: "This coupon is for online orders only." });
    expect(webOnly.total).toBe(99_900);
    const storeOnline = priceCart({ lines: [line()], coupon: coupon({ code: "STORE15", channels: ["pos"] }) });
    expect(storeOnline.coupon).toMatchObject({ ok: false, reason: "This coupon is for in-store purchases only." });

    const combo: Combo = { id: "c", title: "Any 2 for ₹1,499", size: 2, price: 149_900, collection: "x", eligible: () => true, channels: ["pos"] };
    const two = [line({ quantity: 2 })];
    expect(priceCart({ lines: two, rules: { combos: [combo] } }).comboDiscount).toBe(0);
    expect(priceCart({ channel: "pos", storeState: "Maharashtra", lines: two, rules: { combos: [combo] } }).comboDiscount).toBe(2 * 99_900 - 149_900);
  });

  it("never prices above MRP and never trusts a client total (the engine takes catalogue prices only)", () => {
    const p = priceCart({ channel: "pos", storeState: "Maharashtra", lines: [line({ quantity: 3 })] });
    expect(p.total).toBeLessThanOrEqual(p.mrpTotal);
    expect(() => priceCart({ channel: "pos", storeState: "Maharashtra", lines: [line({ unitPrice: -1 })] })).toThrow();
  });
});

describe("HQ-01 order channel fields", () => {
  it("older orders read as web, shipped from WH-01", () => {
    expect(orderChannel({})).toEqual({ channel: "web", soldAt: null, fulfilledFrom: "WH-01" });
    expect(orderChannel({ channel: "pos", soldAt: "MUM-01", fulfilledFrom: "MUM-01" })).toEqual({ channel: "pos", soldAt: "MUM-01", fulfilledFrom: "MUM-01" });
  });
});
