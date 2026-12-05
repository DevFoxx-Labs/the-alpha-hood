import { STORE_CONFIG } from "@/lib/config/store";
import type { Paise } from "@/lib/format";
import { automaticUnitDiscount, PREPAID_OFFER, type AutomaticDiscount, AUTOMATIC_DISCOUNTS } from "@/lib/promotions/automatic";
import { applyCombos, COMBOS, type Combo, type ComboApplication, type ComboResult } from "@/lib/promotions/combos";
import { evaluateCoupon, type Coupon } from "@/lib/promotions/coupons";
import { applyLooks, type Look, type LookApplication, LOOKS } from "@/lib/promotions/looks";
import { forChannel, type SalesChannel } from "./channel";
import { type GstClass, gstClassFor, hsnFor, inclusiveTax, isIntraState, rateFor, splitTax } from "./gst";

/**
 * The ONE place money is computed (CART-02, CHK-05/07/10, PROMO-01…04). Bag, checkout quote, order
 * placement and the payment amount all call this on the server with catalogue prices — never client values.
 *
 * Order of operations: catalogue price → automatic discount → combos → Shop-the-Look → coupon → prepaid offer → shipping,
 * express and COD fees. Channel "pos" (a store counter, POS.md SALE-03): only offers that run on "pos", no prepaid
 * offer / shipping / express / COD fee, and GST in the store's state (storeState). Free shipping is judged on the goods value after combos and coupon (before the
 * prepaid offer, so choosing UPI never adds a shipping fee).
 */
export const SHIPPING_FEE: Paise = STORE_CONFIG.shippingFee;
export const COD_FEE: Paise = STORE_CONFIG.codFee;

export type PaymentMethod = "upi" | "card" | "netbanking" | "wallet" | "cod";
export const PAYMENT_METHODS: PaymentMethod[] = ["upi", "card", "netbanking", "wallet", "cod"];

export interface PricingLineInput {
  lineId: string;
  productId: string;
  category: string;
  subcategory?: string;
  /** The product's GST class (absent = derived from the category) and HSN (absent = the class default). */
  gstClass?: GstClass;
  hsn?: string;
  quantity: number;
  /** Catalogue selling price per unit (paise). */
  unitPrice: Paise;
  unitMrp: Paise;
}

export interface PricingInput {
  /** Absent = "web" (every existing caller). */
  channel?: SalesChannel;
  /** Channel "pos": the store's state = place of supply (over-the-counter sale). Required for pos. */
  storeState?: string | null;
  lines: PricingLineInput[];
  coupon?: Coupon | null;
  payment?: PaymentMethod | null;
  speed?: "standard" | "express";
  /** Express fee from the shipping partner (null = not available). */
  expressFee?: Paise | null;
  shipState?: string | null;
  /**
   * M7c click & collect (web channel): no shipping / express fee, and the goods are supplied at the store, so GST
   * is CGST + SGST of the store's state (`storeState`). CA to confirm (docs/known-gaps.md).
   */
  collect?: boolean;
  customer?: { orderCount: number; couponUses: Record<string, number> } | null;
  now?: Date;
  /** Overridable for tests. */
  rules?: { combos?: Combo[]; automatic?: AutomaticDiscount[]; looks?: Look[] };
  /**
   * Channel "pos" only (POS-SALE-05): manual discount per line (paise), applied after the coupon and before GST, so the
   * tax is on what the customer really pays. The POS service computes and authorises it; never more than the line.
   */
  manualDiscounts?: Record<string, Paise>;
}

export interface PricedLine {
  lineId: string;
  quantity: number;
  unitPrice: Paise;
  unitMrp: Paise;
  automaticDiscount: Paise;
  comboDiscount: Paise;
  lookDiscount: Paise;
  couponDiscount: Paise;
  prepaidDiscount: Paise;
  /** Store counter: manual discount / price override (POS-SALE-05). 0 online. */
  manualDiscount: Paise;
  /** What the customer pays for this line (tax inclusive). */
  net: Paise;
  gstRate: number;
  gst: Paise;
  hsn: string;
}

export interface PriceBreakdown {
  lines: PricedLine[];
  itemCount: number;
  mrpTotal: Paise;
  sellingTotal: Paise;
  saleDiscount: Paise;
  automaticDiscount: Paise;
  comboDiscount: Paise;
  lookDiscount: Paise;
  couponDiscount: Paise;
  prepaidDiscount: Paise;
  manualDiscount: Paise;
  goodsTotal: Paise;
  shipping: Paise;
  expressFee: Paise;
  codFee: Paise;
  total: Paise;
  savings: Paise;
  gst: { cgst: Paise; sgst: Paise; igst: Paise; total: Paise };
  combos: ComboApplication[];
  looks: LookApplication[];
  comboProgress: ComboResult["progress"];
  coupon: { code: string; ok: boolean; discount: Paise; reason?: string; provisional?: string | null } | null;
  freeShippingRemaining: Paise;
}

function assertLine(l: PricingLineInput) {
  for (const v of [l.quantity, l.unitPrice, l.unitMrp]) {
    if (!Number.isSafeInteger(v) || v < 0) throw new Error("Invalid pricing input");
  }
  if (l.quantity < 1 || l.quantity > STORE_CONFIG.maxQtyPerSku) throw new Error("Invalid quantity");
}

export function priceCart(input: PricingInput): PriceBreakdown {
  const now = input.now ?? new Date();
  input.lines.forEach(assertLine);
  const channel: SalesChannel = input.channel ?? "web";
  const pos = channel === "pos";
  if (pos && !input.storeState) throw new Error("A store sale needs the store's state");
  if (input.manualDiscounts && !pos) throw new Error("Manual discounts exist only at a store counter");
  const automatic = forChannel(input.rules?.automatic ?? AUTOMATIC_DISCOUNTS, channel);
  const combos = forChannel(input.rules?.combos ?? COMBOS, channel);
  const looks = forChannel(input.rules?.looks ?? LOOKS, channel);
  const coupon = input.coupon && forChannel([input.coupon], channel).length ? input.coupon : null;

  // 1. Automatic discounts per unit.
  const base = input.lines.map((l) => {
    const auto = automaticUnitDiscount(l.unitPrice, l.category, now, automatic);
    return { ...l, effectiveUnit: l.unitPrice - auto.discount, autoTotal: auto.discount * l.quantity };
  });

  // 2. Combos on the post-automatic unit price.
  const combo = applyCombos(
    base.map((l) => ({ lineId: l.lineId, unitPrice: l.effectiveUnit, quantity: l.quantity, category: l.category, subcategory: l.subcategory })),
    combos,
    now,
  );
  // 2b. Shop the Look (PROMO-05): one unit of each item of a complete look, on units not used by a combo.
  const look = applyLooks(
    base.map((l) => ({ lineId: l.lineId, productId: l.productId, unitPrice: l.effectiveUnit, quantity: l.quantity, bundledUnits: combo.lineBundledUnits.get(l.lineId) ?? 0 })),
    now,
    looks,
  );
  const afterCombo = base.map((l) => ({
    ...l,
    value: l.effectiveUnit * l.quantity - (combo.lineDiscounts.get(l.lineId) ?? 0) - (look.lineDiscounts.get(l.lineId) ?? 0),
  }));

  // 3. Coupon.
  // A store sale has no online payment step: coupons judge it as prepaid; COD and the prepaid offer don't exist.
  const payment = pos ? null : (input.payment ?? null);
  let couponInfo: PriceBreakdown["coupon"] =
    input.coupon && !coupon ? { code: input.coupon.code, ok: false, discount: 0, reason: pos ? "This coupon is for online orders only." : "This coupon is for in-store purchases only." } : null;
  let couponAlloc = new Map<string, Paise>();
  if (coupon) {
    const ev = evaluateCoupon(coupon, {
      lines: afterCombo.map((l) => ({
        lineId: l.lineId,
        category: l.category,
        value: l.value,
        // Combo and look units are already discounted: "no stacking" coupons skip them.
        nonComboValue: Math.max(0, l.quantity - (combo.lineBundledUnits.get(l.lineId) ?? 0) - (look.lookUnits.get(l.lineId) ?? 0)) * l.effectiveUnit,
      })),
      payment: pos ? "prepaid" : payment === null ? null : payment === "cod" ? "cod" : "prepaid",
      customer: input.customer
        ? { orderCount: input.customer.orderCount, uses: input.customer.couponUses[coupon.code] ?? 0 }
        : null,
      now,
    });
    if (ev.ok) {
      couponAlloc = ev.allocations;
      couponInfo = { code: coupon.code, ok: true, discount: ev.discount, provisional: ev.provisional };
    } else {
      couponInfo = { code: coupon.code, ok: false, discount: 0, reason: ev.reason };
    }
  }

  // 3b. Store counter: manual discount (authorised by the POS service), never below zero.
  const manual = new Map<string, Paise>();
  for (const [lineId, d] of Object.entries(input.manualDiscounts ?? {})) {
    if (!Number.isSafeInteger(d) || d < 0) throw new Error("Invalid manual discount");
    if (d > 0) manual.set(lineId, d);
  }
  const afterCoupon = afterCombo.map((l) => {
    const value = l.value - (couponAlloc.get(l.lineId) ?? 0) - (manual.get(l.lineId) ?? 0);
    if (value < 0) throw new Error("Manual discount is more than the line");
    return { ...l, value };
  });
  const goodsBeforePrepaid = afterCoupon.reduce((n, l) => n + l.value, 0);

  // 4. Prepaid offer.
  const prepaidAlloc = new Map<string, Paise>();
  let prepaidDiscount = 0;
  if (payment && (PREPAID_OFFER.methods as readonly string[]).includes(payment) && goodsBeforePrepaid > 0) {
    prepaidDiscount = Math.min(Math.floor((goodsBeforePrepaid * PREPAID_OFFER.percent) / 100), PREPAID_OFFER.max);
    let allocated = 0;
    afterCoupon.forEach((l, i) => {
      const share = i === afterCoupon.length - 1 ? prepaidDiscount - allocated : Math.floor((prepaidDiscount * l.value) / goodsBeforePrepaid);
      allocated += share;
      prepaidAlloc.set(l.lineId, share);
    });
  }

  // 5. Lines with GST.
  const intra = pos || input.collect ? true : isIntraState(input.shipState);
  const gst = { cgst: 0, sgst: 0, igst: 0, total: 0 };
  const lines: PricedLine[] = afterCoupon.map((l) => {
    const net = l.value - (prepaidAlloc.get(l.lineId) ?? 0);
    const cls = l.gstClass ?? gstClassFor(l.category);
    const rate = rateFor(cls, Math.floor(net / l.quantity));
    const tax = inclusiveTax(net, rate);
    const split = splitTax(tax, intra);
    gst.cgst += split.cgst;
    gst.sgst += split.sgst;
    gst.igst += split.igst;
    gst.total += tax;
    return {
      lineId: l.lineId,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      unitMrp: l.unitMrp,
      automaticDiscount: l.autoTotal,
      comboDiscount: combo.lineDiscounts.get(l.lineId) ?? 0,
      lookDiscount: look.lineDiscounts.get(l.lineId) ?? 0,
      couponDiscount: couponAlloc.get(l.lineId) ?? 0,
      prepaidDiscount: prepaidAlloc.get(l.lineId) ?? 0,
      manualDiscount: manual.get(l.lineId) ?? 0,
      net,
      gstRate: rate,
      gst: tax,
      hsn: hsnFor(cls, l.hsn),
    };
  });

  const mrpTotal = input.lines.reduce((n, l) => n + l.unitMrp * l.quantity, 0);
  const sellingTotal = input.lines.reduce((n, l) => n + l.unitPrice * l.quantity, 0);
  const goodsTotal = lines.reduce((n, l) => n + l.net, 0);
  const hasItems = lines.length > 0;
  const shipping = pos || input.collect || !hasItems || goodsBeforePrepaid >= STORE_CONFIG.freeShippingThreshold ? 0 : SHIPPING_FEE;
  const expressFee = !pos && !input.collect && hasItems && input.speed === "express" && input.expressFee ? input.expressFee : 0;
  const codFee = !pos && hasItems && payment === "cod" ? COD_FEE : 0;
  const sum = (k: keyof Pick<PricedLine, "automaticDiscount" | "comboDiscount" | "lookDiscount" | "couponDiscount" | "manualDiscount">) => lines.reduce((n, l) => n + l[k], 0);

  const breakdown: PriceBreakdown = {
    lines,
    itemCount: lines.reduce((n, l) => n + l.quantity, 0),
    mrpTotal,
    sellingTotal,
    saleDiscount: Math.max(0, mrpTotal - sellingTotal),
    automaticDiscount: sum("automaticDiscount"),
    comboDiscount: sum("comboDiscount"),
    lookDiscount: sum("lookDiscount"),
    couponDiscount: sum("couponDiscount"),
    prepaidDiscount,
    manualDiscount: sum("manualDiscount"),
    goodsTotal,
    shipping,
    expressFee,
    codFee,
    total: goodsTotal + shipping + expressFee + codFee,
    savings: 0,
    gst,
    combos: combo.applications,
    looks: look.applications,
    comboProgress: combo.progress,
    coupon: couponInfo,
    freeShippingRemaining: pos ? 0 : hasItems ? Math.max(0, STORE_CONFIG.freeShippingThreshold - goodsBeforePrepaid) : STORE_CONFIG.freeShippingThreshold,
  };
  breakdown.savings =
    breakdown.saleDiscount + breakdown.automaticDiscount + breakdown.comboDiscount + breakdown.lookDiscount + breakdown.couponDiscount + breakdown.prepaidDiscount + breakdown.manualDiscount;
  return breakdown;
}
