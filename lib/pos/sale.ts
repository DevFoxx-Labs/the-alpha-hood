import { randomBytes } from "node:crypto";
import { buildSizeSku } from "@/lib/codes/format";
import type { CommerceAdapter } from "@/lib/commerce/types";
import type { CustomerStore } from "@/lib/customers/store";
import { isPlaceholder, LEGAL_CONFIG, type LegalConfig } from "@/lib/legal/config";
import type { Location } from "@/lib/locations/types";
import { financialYear } from "@/lib/orders/lifecycle";
import { siteUrl } from "@/lib/seo/site";
import { priceCart, type PricingLineInput } from "@/lib/pricing/price-cart";
import { type Coupon, normaliseCouponCode } from "@/lib/promotions/coupons";
import { lookupCoupon } from "@/lib/promotions/lookup";
import { splitTax } from "@/lib/pricing/gst";
import { StockError, type StockLedger } from "@/lib/stock/ledger";
import { approve, PosAuthError, type PosContext } from "./auth";
import { discountLimitBp, discountNeedsApproval, POS_DISCOUNT_LIMIT_BP, posCan } from "./permissions";
import { type Adjustment, computeManual, DiscountInputError, type ManualResult, parseAdjustments } from "./discounts";
import type { PosStaff } from "./auth-types";
import { attachedCustomer, parseBuyer } from "./customers";
import { earnOnSale, prepareWallet, returnWallet, takeWallet, type WalletDeps } from "./wallet";
import { approveStaffPurchase, prepareStaffPurchase } from "./staff-purchase";
import type { OrderStore } from "@/lib/orders/store";
import { annualSpend } from "@/lib/loyalty/service";
import { billPrefix, type BagLineInput, gstinMatchesState, parseBag, parseTenders, type PosSale, SALE_KEY_RE, SaleInputError, type SaleLine, type SaleSeller, type SaleBuyer, type SaleCustomer, type SaleTotals, settle, type TenderInput, VOID_WINDOW_MS } from "./sale-types";
import { SaleNotVoidableError, SaleShiftClosedError, type SaleStore } from "./sale-store";
import { istDate, shiftIsStale } from "./shift-types";
import type { ShiftDeps } from "./shifts";

/**
 * POS-M1c selling — the one service for the register's bag and bills (POS-SALE-01…03/08, POS-PAY-01/03/04/06/07,
 * POS-BILL-01…03/07). The register sends only WHAT is sold (product + size + qty) and how it was paid; every price,
 * discount, tax and total comes from the catalogue + `priceCart` (channel "pos") here.
 */
export interface SaleDeps extends ShiftDeps {
  sales: SaleStore;
  commerce: CommerceAdapter;
  stock: StockLedger;
  /** POS-M2a: the attached customer is read from the register-bound token. */
  customers: CustomerStore;
  /** Defaults to the live legal config (Admin → Settings). */
  legal?: LegalConfig;
  /** POS-M2c: Hood Coins, store credit, gift cards (absent = the register can't take them). */
  wallet?: Omit<WalletDeps, "customers"> & { orders?: Pick<OrderStore, "listByCustomer"> };
}

const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof SaleInputError || e instanceof DiscountInputError) throw new PosAuthError("invalid_input", e.message, 422);
    throw e;
  }
};

/**
 * POS-BILL-01: a GST bill needs the seller's real legal name and address and the store's GSTIN. Until the owner
 * fills them in, the register refuses to bill (never a bill with placeholder legal data).
 */
export async function sellerFor(deps: Pick<SaleDeps, "locations" | "legal">, storeCode: string): Promise<{ location: Location; seller: SaleSeller; prefix: string }> {
  const location = await deps.locations.getByCode(storeCode);
  if (!location || location.type !== "store" || location.status !== "active" || !location.capabilities.sellsInStore) throw new PosAuthError("not_ready", "This store isn't open for counter sales.", 409);
  const legal = deps.legal ?? LEGAL_CONFIG;
  const missing = [
    !location.gstin && "the store's GSTIN (Admin → Stores & locations)",
    isPlaceholder(legal.entityName) && "the registered company name (Admin → Settings → Legal)",
    isPlaceholder(legal.registeredAddress) && "the registered office address (Admin → Settings → Legal)",
  ].filter(Boolean);
  if (missing.length) throw new PosAuthError("not_ready", `Bills can't be made yet. Missing: ${missing.join("; ")}.`, 409);
  if (!gstinMatchesState(location.gstin, location.address.state)) throw new PosAuthError("not_ready", `The store's GSTIN (${location.gstin.slice(0, 2)}…) isn't a ${location.address.state} GSTIN. Fix it in Admin → Stores & locations.`, 409);
  const prefix = billPrefix(location.code);
  const clash = (await deps.locations.list()).find((l) => l.code !== location.code && l.type === "store" && /^[A-Z]{2,4}-\d{2}$/.test(l.code) && billPrefix(l.code) === prefix);
  if (clash) throw new PosAuthError("not_ready", `Stores ${location.code} and ${clash.code} would share the bill series ${prefix}. Ask the owner.`, 409);
  const a = location.address;
  return {
    location,
    prefix,
    seller: {
      legalName: legal.entityName,
      storeName: location.name,
      address: [a.line1, a.line2, a.landmark, `${a.city} ${a.pincode}`, a.state].filter(Boolean).join(", "),
      state: a.state,
      gstin: location.gstin,
      phone: location.phone,
      grievance: isPlaceholder(legal.grievanceEmail) ? null : legal.grievanceEmail,
      privacyUrl: siteUrl("/privacy"),
    },
  };
}

/** UPI QR (POS-PAY-02): the manual discounts are approved when the QR is made; returns the approver's id (or null). */
export async function authoriseCounterDiscount(deps: SaleDeps, ctx: PosContext, m: { total: number; base: number; shareBp: number; override: boolean }, approver: unknown, now = new Date()): Promise<string | null> {
  const by = await authoriseManual(deps, ctx, { perLine: {}, applied: [], ...m }, approver, now);
  return by?.id ?? null;
}

/** POS-SALE-04: what the price engine needs to judge a coupon for this customer (null = walk-in). */
type CouponCustomer = { orderCount: number; couponUses: Record<string, number> } | null;

export interface PriceExtras {
  coupon?: Coupon | null;
  customer?: CouponCustomer;
  adjustments?: Adjustment[];
}

/**
 * Prices a bag with the catalogue + the one price engine. Unknown products / sizes and prices above MRP are refused.
 * Manual discounts: priced once to learn each line's value after offers, then again with the discounts so GST is
 * charged on what the customer pays.
 */
async function price(deps: SaleDeps, state: string, bag: BagLineInput[], extras: PriceExtras = {}) {
  const products = await Promise.all(bag.map((l) => deps.commerce.getProductById(l.productId)));
  const inputs: PricingLineInput[] = bag.map((l, i) => {
    const p = products[i];
    if (!p || !p.sizes.some((s) => s.label === l.size)) throw new SaleInputError("A product in the bag is no longer sold. Remove it and scan again.");
    if (p.price > p.mrp) throw new SaleInputError(`${p.title}: the price is above MRP — the catalogue must be fixed first.`);
    return { lineId: String(i), productId: p.id, category: p.category, subcategory: p.subcategory, gstClass: p.gstClass, hsn: p.hsn, quantity: l.qty, unitPrice: p.price, unitMrp: p.mrp };
  });
  const base = { channel: "pos" as const, storeState: state, lines: inputs, coupon: extras.coupon ?? null, customer: extras.customer ?? null };
  let b = priceCart(base);
  let manual: ManualResult | null = null;
  if (extras.adjustments?.length) {
    manual = computeManual(
      b.lines.map((pl, i) => ({ lineId: pl.lineId, productId: bag[i].productId, size: bag[i].size, qty: pl.quantity, unitPrice: pl.unitPrice, value: pl.net })),
      extras.adjustments,
    );
    b = priceCart({ ...base, manualDiscounts: manual.perLine });
  }
  const lines = b.lines.map((pl, i): SaleLine => {
    const p = products[i]!;
    const tax = splitTax(pl.gst, true);
    let sku = "";
    try {
      sku = p.sku ? buildSizeSku(p.sku, bag[i].size) : "";
    } catch {
      sku = p.sku ?? "";
    }
    return {
      productId: p.id,
      size: bag[i].size,
      sku,
      title: p.title,
      colour: p.colour.name,
      hsn: pl.hsn,
      qty: pl.quantity,
      unitMrp: pl.unitMrp,
      unitPrice: pl.unitPrice,
      discount: pl.automaticDiscount + pl.comboDiscount + pl.lookDiscount + pl.couponDiscount + pl.manualDiscount,
      manualDiscount: pl.manualDiscount,
      net: pl.net,
      gstRate: pl.gstRate,
      taxable: pl.net - pl.gst,
      cgst: tax.cgst,
      sgst: tax.sgst,
    };
  });
  const sum = (f: (l: SaleLine) => number) => lines.reduce((n, l) => n + f(l), 0);
  const total = sum((l) => l.net);
  const mrp = sum((l) => l.unitMrp * l.qty);
  return {
    lines,
    totals: { items: sum((l) => l.qty), mrp, savings: mrp - total, taxable: sum((l) => l.taxable), cgst: sum((l) => l.cgst), sgst: sum((l) => l.sgst), total } as Omit<SaleTotals, "roundOff" | "payable">,
    coupon: b.coupon,
    manual,
  };
}

/** The highest manual discount anyone at a counter may approve (store lead). Above it: the owner (not at the counter). */
const COUNTER_MAX_BP = Math.max(...Object.values(POS_DISCOUNT_LIMIT_BP));

/** Does this person need a second person for these manual discounts (share of the bag, price override)? */
function needsApproval(staff: Pick<PosStaff, "assignments">, storeCode: string, manual: ManualResult | null): boolean {
  if (!manual || manual.total === 0) return false;
  return discountNeedsApproval(manual.total, manual.base, discountLimitBp(staff.assignments, storeCode)) || (manual.override && !posCan(staff.assignments, storeCode, "pos.override_price"));
}

/**
 * POS-SALE-05: checks the manual discounts against the person's limit; above it, a store lead's PIN whose own limit
 * covers it (never the person asking). Above the store lead limit the counter can't approve at all.
 */
async function authoriseManual(deps: SaleDeps, ctx: PosContext, manual: ManualResult | null, approver: unknown, now: Date): Promise<PosStaff | null> {
  if (!manual || manual.total === 0) return null;
  if (manual.shareBp > COUNTER_MAX_BP) throw new PosAuthError("forbidden", `Discounts above ${COUNTER_MAX_BP / 100}% of the bill need the owner — not possible at the counter.`, 403);
  if (!needsApproval(ctx.staff, ctx.storeCode, manual)) return null;
  if (!approver) throw new PosAuthError("needs_approval", manual.override ? "A price change needs a store lead's PIN." : `This discount is above your limit — a store lead's PIN is needed.`, 409);
  const a = (typeof approver === "object" ? approver : {}) as Record<string, unknown>;
  const by = await approve(deps, ctx.device, ctx.staff.id, { approverId: a.staffId, pin: a.pin }, now);
  if (needsApproval(by, ctx.storeCode, manual)) throw new PosAuthError("forbidden", "That discount is above the approver's limit too.", 403);
  return by;
}

/** POS-SALE-04: the coupon typed or scanned at the counter. Once-per-customer coupons need the customer attached. */
async function couponFor(raw: unknown, customer: SaleCustomer | null, deps: SaleDeps): Promise<{ coupon: Coupon | null; context: CouponCustomer }> {
  const c = customer ? await deps.customers.get(customer.id) : null;
  const context = c ? { orderCount: c.orderCount, couponUses: c.couponUses } : null;
  if (raw === undefined || raw === null || raw === "") return { coupon: null, context };
  const code = normaliseCouponCode(raw);
  const coupon = code ? await lookupCoupon(code) : null;
  if (!coupon) throw new SaleInputError("That coupon code isn't valid.");
  if ((coupon.firstOrderOnly || coupon.perCustomerLimit !== undefined) && !customer) throw new SaleInputError("This coupon is once per customer — add the customer first.");
  return { coupon, context };
}

/** POS-SALE-07: each line's salesperson (default: the signed-in person) must be active at this store. */
async function salespeople(deps: SaleDeps, ctx: PosContext, lines: SaleLine[], bag: BagLineInput[]): Promise<SaleLine[]> {
  const ids = [...new Set(bag.map((l) => l.salespersonId).filter((x): x is string => !!x && x !== ctx.staff.id))];
  const people = new Map<string, string>([[ctx.staff.id, ctx.staff.name]]);
  for (const id of ids) {
    const s = await deps.store.getStaff(id);
    if (!s || s.status !== "active" || !s.assignments.some((a) => a.storeCode === ctx.storeCode)) throw new SaleInputError("That salesperson doesn't work at this store.");
    people.set(s.id, s.name);
  }
  return lines.map((l, i) => {
    const id = bag[i].salespersonId ?? ctx.staff.id;
    return { ...l, salespersonId: id, salespersonName: people.get(id) };
  });
}

/**
 * POS-CUS-01/05: who the bill is for — the customer from the register-bound attach token (an expired / foreign /
 * tampered token is refused, never silently dropped) and an optional B2B buyer.
 */
export async function counterParties(deps: SaleDeps, ctx: PosContext, input: { customer?: unknown; buyer?: unknown }, now = new Date()): Promise<{ customer: SaleCustomer | null; buyer: SaleBuyer | null }> {
  let customer: SaleCustomer | null = null;
  if (input.customer !== undefined && input.customer !== null) {
    customer = await attachedCustomer(deps, ctx.device.id, input.customer, now);
    if (!customer) throw new PosAuthError("invalid_input", "The customer link expired. Add the customer again (new code).", 422);
  }
  return { customer, buyer: parseBuyer(input.buyer) };
}

/** POS-SALE-01…03: the bag as priced on the server, plus how many of each are in this store (display only). */
export async function quoteBag(deps: SaleDeps, ctx: PosContext, input: { lines: unknown; coupon?: unknown; adjustments?: unknown; customer?: unknown; staffPurchase?: unknown }, now = new Date()) {
  return wrap(async () => {
    const bag = parseBag(input.lines);
    const { location } = await sellerFor(deps, ctx.storeCode);
    const { customer } = await counterParties(deps, ctx, { customer: input.customer }, now);
    const { coupon, context } = await couponFor(input.coupon, customer, deps);
    const staff = await prepareStaffPurchase(deps, ctx, input.staffPurchase);
    const adjustments = staff ? [staff.adjustment] : parseAdjustments(input.adjustments);
    const priced = await price(deps, location.address.state, bag, { coupon, customer: context, adjustments });
    const levels = await deps.stock.levels({ locationCodes: [ctx.storeCode], productIds: [...new Set(bag.map((l) => l.productId))] });
    const here = (l: BagLineInput) => levels.find((x) => x.productId === l.productId && x.size === l.size)?.onHand ?? 0;
    const manual = priced.manual;
    return {
      lines: priced.lines,
      totals: priced.totals,
      coupon: priced.coupon,
      manual: manual ? { total: manual.total, base: manual.base, shareBp: manual.shareBp, override: manual.override, needsApproval: staff ? true : needsApproval(ctx.staff, ctx.storeCode, manual), overCounterLimit: staff ? false : manual.shareBp > COUNTER_MAX_BP } : null,
      staffPurchase: staff ? { buyerId: staff.buyer.id, buyerName: staff.buyer.name, percent: staff.percent } : null,
      stock: bag.map((l) => ({ productId: l.productId, size: l.size, here: here(l) })),
    };
  });
}

/**
 * POS-PAY-07 / POS-BILL-02: completes a sale. Needs this register's open shift (not from an earlier day); tenders
 * must cover the bill exactly (cash gives change); stock, the bill number and the drawer change in one transaction.
 * The same `key` again returns the same bill.
 */
export async function completeSale(
  deps: SaleDeps,
  ctx: PosContext,
  input: { key: unknown; lines: unknown; tenders: unknown; customer?: unknown; buyer?: unknown; coupon?: unknown; adjustments?: unknown; approver?: unknown; spendToken?: unknown; staffPurchase?: unknown },
  now = new Date(),
  /**
   * Server only (POS-PAY-02): a UPI QR payment the gateway confirmed, with the customer / buyer resolved when the QR
   * was made. Never taken from the register's request.
   */
  confirmed?: { upiQr: { paymentId: string; amount: number }; customer?: SaleCustomer | null; buyer?: SaleBuyer | null; approverId?: string | null },
): Promise<{ sale: PosSale; replay: boolean }> {
  return wrap(async () => {
    if (typeof input.key !== "string" || !SALE_KEY_RE.test(input.key)) throw new SaleInputError("Missing sale key. Reload the register.");
    const prior = await deps.sales.byKey(ctx.device.id, input.key);
    if (prior) return { sale: prior, replay: true };
    const shift = await deps.shifts.openFor(ctx.device.id);
    if (!shift) throw new PosAuthError("conflict", "Open a shift before selling.", 409);
    if (shiftIsStale(shift, now)) throw new PosAuthError("conflict", `This shift is from ${shift.businessDate}. Close it and open a new one.`, 409);
    const bag = parseBag(input.lines);
    const fromRegister = Array.isArray(input.tenders) && input.tenders.length === 0 && confirmed ? [] : parseTenders(input.tenders);
    const tenders: TenderInput[] = confirmed ? [...fromRegister, { type: "upi_qr", ...confirmed.upiQr }] : fromRegister;
    const { location, seller, prefix } = await sellerFor(deps, ctx.storeCode);
    const { customer, buyer } = confirmed ? { customer: confirmed.customer ?? null, buyer: confirmed.buyer ?? null } : await counterParties(deps, ctx, input, now);
    const { coupon, context } = await couponFor(input.coupon, customer, deps);
    const typed = parseAdjustments(input.adjustments);
    // POS-SALE-12: a staff purchase replaces hand discounts with the staff discount, approved by a store lead.
    const staff = confirmed ? null : await prepareStaffPurchase(deps, ctx, input.staffPurchase);
    if (staff && typed.length) throw new SaleInputError("A staff purchase can't have other hand discounts.");
    const adjustments = staff ? [staff.adjustment] : typed;
    const priced = await price(deps, location.address.state, bag, { coupon, customer: context, adjustments });
    if (priced.coupon && !priced.coupon.ok) throw new SaleInputError(priced.coupon.reason ?? "That coupon can't be used on this bill.");
    // POS-SALE-05: approved here, or (UPI QR) already approved when the QR was made.
    const staffApprover = staff ? await approveStaffPurchase({ ...deps, sales: deps.sales }, ctx, staff, priced.totals.total, input.approver, now) : null;
    const approver = staffApprover ?? (confirmed ? (confirmed.approverId ? await deps.store.getStaff(confirmed.approverId) : null) : await authoriseManual(deps, ctx, priced.manual, input.approver, now));
    if (confirmed && priced.manual && needsApproval(ctx.staff, ctx.storeCode, priced.manual) && !approver) throw new PosAuthError("needs_approval", "The discount wasn't approved.", 409);
    const lines = await salespeople(deps, ctx, priced.lines, bag);
    const settled = settle(priced.totals.total, tenders);
    // POS-PAY-05: coins / store credit (the customer's spend code for this bill) and gift cards, checked before anything is taken.
    const usesWallet = settled.tenders.some((t) => t.type === "coins" || t.type === "store_credit" || t.type === "gift_card" || t.type === "exchange");
    if (usesWallet && !deps.wallet) throw new PosAuthError("not_ready", "Hood Coins, store credit and gift cards can't be taken on this register yet.", 409);
    const giftCode = (tenders.find((t) => t.type === "gift_card") as { code?: string } | undefined)?.code ?? null;
    const walletTenders = usesWallet ? await prepareWallet({ ...deps.wallet!, customers: deps.customers }, ctx, { key: input.key, spendToken: input.spendToken, customer, goodsTotal: priced.totals.total, giftCode }, settled.tenders, now) : settled.tenders;
    const sale: Omit<PosSale, "number"> = {
      id: `sale_${randomBytes(10).toString("hex")}`,
      storeCode: ctx.storeCode,
      deviceId: ctx.device.id,
      shiftId: shift.id,
      cashierId: ctx.staff.id,
      cashierName: ctx.staff.name,
      key: input.key,
      businessDate: istDate(now),
      createdAt: now.toISOString(),
      status: "completed",
      seller,
      placeOfSupply: location.address.state,
      lines,
      totals: { ...priced.totals, roundOff: settled.roundOff, payable: settled.payable },
      tenders: walletTenders,
      customer,
      buyer,
      coupon: priced.coupon?.ok ? { code: priced.coupon.code, discount: priced.coupon.discount } : null,
      staffPurchase: staff && staffApprover ? { buyerId: staff.buyer.id, buyerName: staff.buyer.name, percent: staff.percent, approverId: staffApprover.id, approverName: staffApprover.name } : null,
      manual: priced.manual && priced.manual.total > 0 ? { total: priced.manual.total, shareBp: priced.manual.shareBp, items: priced.manual.applied, byId: ctx.staff.id, approverId: approver?.id ?? null, approverName: approver?.name ?? null } : null,
    };
    // Wallet value is taken just before the bill's transaction (own ledgers, unique references) and put back if the
    // bill isn't made — or if a parallel retry of the same sale key made it first.
    const undo = usesWallet ? await takeWallet({ ...deps.wallet!, customers: deps.customers }, { id: sale.id, customer, tenders: walletTenders }, now) : null;
    try {
      const done = await deps.sales.complete({ sale, prefix, fy: financialYear(now), shift: { id: shift.id, cashIn: settled.cashIn, amount: settled.payable } });
      if (done.replay && undo) await undo();
      // After commit (never inside the sale's transaction): order count, coupon use, coins earned.
      if (!done.replay && done.sale.customer) {
        await deps.customers.recordOrder(done.sale.customer.id, done.sale.coupon?.code ?? null).catch(() => undefined);
        if (deps.wallet) {
          const spend = deps.wallet.orders ? await annualSpend(done.sale.customer.id, deps.wallet.orders, now).catch(() => 0) : 0;
          await earnOnSale({ ...deps.wallet, customers: deps.customers }, done.sale, spend, now).catch(() => 0);
        }
      }
      return done;
    } catch (e) {
      if (undo) await undo();
      if (e instanceof SaleShiftClosedError) throw new PosAuthError("conflict", "The shift was closed. Open a new shift and try again.", 409);
      if (e instanceof StockError && e.code === "below_zero") throw new PosAuthError("out_of_stock", `${e.message}. Check the tag, or move stock here first (Transfers).`, 409);
      throw e;
    }
  });
}

/** A bill of THIS register's store (receipt view / print). Other stores' bills are "not found". */
export async function saleForStore(deps: Pick<SaleDeps, "sales">, ctx: PosContext, id: unknown): Promise<PosSale> {
  const sale = typeof id === "string" && /^sale_[a-f0-9]{20}$/.test(id) ? await deps.sales.get(id) : null;
  if (!sale || sale.storeCode !== ctx.storeCode) throw new PosAuthError("invalid_input", "Bill not found.", 404);
  return sale;
}

/** Bills of this register's open shift, newest first (the register's "recent bills" list). */
export async function shiftSales(deps: Pick<SaleDeps, "sales" | "shifts">, ctx: PosContext): Promise<PosSale[]> {
  const shift = await deps.shifts.openFor(ctx.device.id);
  return shift ? deps.sales.list({ shiftId: shift.id, limit: 100 }) : [];
}

/** POS-BILL-05: reprint = the same bill marked "DUPLICATE COPY"; every reprint is recorded (who, when). */
export async function reprintSale(deps: Pick<SaleDeps, "sales">, ctx: PosContext, id: unknown, now = new Date()): Promise<PosSale> {
  const sale = await saleForStore(deps, ctx, id);
  const saved = await deps.sales.reprint(sale.id, { by: ctx.staff.id, byName: ctx.staff.name, at: now.toISOString() });
  if (!saved) throw new PosAuthError("invalid_input", "Bill not found.", 404);
  return saved;
}

/**
 * POS-BILL-07 void: only on this register, on the bill's own shift while it's still open, within 60 minutes ("before
 * the customer leaves"), with a reason. A store lead may void; anyone else needs a store lead's PIN. Card / UPI on the
 * machine must be voided on the machine first (confirmed by `machineVoided`). UPI QR bills are refunded as a return
 * (M3), never voided here. Stock goes back to the shelf and the cash leaves the drawer in the same transaction; the
 * bill keeps its number, marked VOID.
 */
export async function voidSale(deps: SaleDeps, ctx: PosContext, input: { id: unknown; reason: unknown; approver?: unknown; machineVoided?: unknown }, now = new Date()): Promise<PosSale> {
  const sale = await saleForStore(deps, ctx, input.id);
  if (sale.status !== "completed") throw new PosAuthError("conflict", "This bill is already voided.", 409);
  if (Object.values(sale.returned ?? {}).some((n) => n > 0)) throw new PosAuthError("conflict", "Part of this bill was already returned — take the rest back as a return.", 409);
  if (sale.deviceId !== ctx.device.id) throw new PosAuthError("forbidden", "Void a bill on the register that made it.", 403);
  if (now.getTime() - Date.parse(sale.createdAt) > VOID_WINDOW_MS) throw new PosAuthError("conflict", "Bills older than 60 minutes can't be voided — take it back as a return.", 409);
  if (sale.tenders.some((t) => t.type === "upi_qr")) throw new PosAuthError("conflict", "UPI QR bills can't be voided at the counter — they are refunded as a return.", 409);
  if (sale.tenders.some((t) => t.type === "card" || t.type === "upi_edc") && input.machineVoided !== true) throw new PosAuthError("invalid_input", "Void the card / UPI payment on the machine first, then confirm here.", 422);
  const reason = typeof input.reason === "string" ? input.reason.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
  if (reason.length < 3 || reason.length > 200) throw new PosAuthError("invalid_input", "Add a reason (3–200 characters).", 422);
  const shift = await deps.shifts.openFor(ctx.device.id);
  if (!shift || shift.id !== sale.shiftId) throw new PosAuthError("conflict", "The bill's shift is closed — take it back as a return.", 409);
  let approverId: string | null = null;
  if (!posCan(ctx.staff.assignments, ctx.storeCode, "pos.void")) {
    if (!input.approver) throw new PosAuthError("needs_approval", "A store lead must approve the void (their PIN).", 409);
    const a = (typeof input.approver === "object" ? input.approver : {}) as Record<string, unknown>;
    approverId = (await approve(deps, ctx.device, ctx.staff.id, { approverId: a.staffId, pin: a.pin }, now)).id;
  }
  const cashOut = sale.tenders.reduce((n, t) => n + (t.type === "cash" ? t.amount : 0), 0);
  try {
    const voided = await deps.sales.void({ saleId: sale.id, shiftId: shift.id, entry: { by: ctx.staff.id, byName: ctx.staff.name, approverId, reason, at: now.toISOString() }, cashOut, amount: sale.totals.payable });
    // POS-PAY-05: coins / store credit / gift card value back where it came from; coins earned on the bill taken back.
    // Idempotent per bill, so a retry after a failure here can't return twice.
    if (deps.wallet && (voided.customer || voided.tenders.some((t) => t.type === "gift_card" || t.type === "exchange"))) await returnWallet({ ...deps.wallet, customers: deps.customers }, voided, now);
    return voided;
  } catch (e) {
    if (e instanceof SaleNotVoidableError) throw new PosAuthError("conflict", "This bill is already voided.", 409);
    if (e instanceof SaleShiftClosedError) throw new PosAuthError("conflict", "The bill's shift is closed — take it back as a return.", 409);
    throw e;
  }
}
