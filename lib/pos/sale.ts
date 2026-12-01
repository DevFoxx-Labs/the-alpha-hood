import { randomBytes } from "node:crypto";
import { buildSizeSku } from "@/lib/codes/format";
import type { CommerceAdapter } from "@/lib/commerce/types";
import { isPlaceholder, LEGAL_CONFIG, type LegalConfig } from "@/lib/legal/config";
import type { Location } from "@/lib/locations/types";
import { financialYear } from "@/lib/orders/lifecycle";
import { priceCart } from "@/lib/pricing/price-cart";
import { splitTax } from "@/lib/pricing/gst";
import { StockError, type StockLedger } from "@/lib/stock/ledger";
import { PosAuthError, type PosContext } from "./auth";
import { billPrefix, type BagLineInput, gstinMatchesState, parseBag, parseTenders, type PosSale, SALE_KEY_RE, SaleInputError, type SaleLine, type SaleSeller, type SaleTotals, settle } from "./sale-types";
import { SaleShiftClosedError, type SaleStore } from "./sale-store";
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
  /** Defaults to the live legal config (Admin → Settings). */
  legal?: LegalConfig;
}

const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof SaleInputError) throw new PosAuthError("invalid_input", e.message, 422);
    throw e;
  }
};

/**
 * POS-BILL-01: a GST bill needs the seller's real legal name and address and the store's GSTIN. Until the owner
 * fills them in, the register refuses to bill (never a bill with placeholder legal data).
 */
async function sellerFor(deps: SaleDeps, storeCode: string): Promise<{ location: Location; seller: SaleSeller; prefix: string }> {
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
    },
  };
}

/** Prices a bag with the catalogue + the one price engine. Unknown products / sizes and prices above MRP are refused. */
async function price(deps: SaleDeps, state: string, bag: BagLineInput[]): Promise<{ lines: SaleLine[]; totals: Omit<SaleTotals, "roundOff" | "payable"> }> {
  const products = await Promise.all(bag.map((l) => deps.commerce.getProductById(l.productId)));
  const inputs = bag.map((l, i) => {
    const p = products[i];
    if (!p || !p.sizes.some((s) => s.label === l.size)) throw new SaleInputError("A product in the bag is no longer sold. Remove it and scan again.");
    if (p.price > p.mrp) throw new SaleInputError(`${p.title}: the price is above MRP — the catalogue must be fixed first.`);
    return { lineId: String(i), productId: p.id, category: p.category, subcategory: p.subcategory, gstClass: p.gstClass, hsn: p.hsn, quantity: l.qty, unitPrice: p.price, unitMrp: p.mrp };
  });
  const b = priceCart({ channel: "pos", storeState: state, lines: inputs });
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
      discount: pl.automaticDiscount + pl.comboDiscount + pl.lookDiscount + pl.couponDiscount,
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
  return { lines, totals: { items: sum((l) => l.qty), mrp, savings: mrp - total, taxable: sum((l) => l.taxable), cgst: sum((l) => l.cgst), sgst: sum((l) => l.sgst), total } };
}

/** POS-SALE-01…03: the bag as priced on the server, plus how many of each are in this store (display only). */
export async function quoteBag(deps: SaleDeps, ctx: PosContext, input: { lines: unknown }) {
  return wrap(async () => {
    const bag = parseBag(input.lines);
    const { location } = await sellerFor(deps, ctx.storeCode);
    const priced = await price(deps, location.address.state, bag);
    const levels = await deps.stock.levels({ locationCodes: [ctx.storeCode], productIds: [...new Set(bag.map((l) => l.productId))] });
    const here = (l: BagLineInput) => levels.find((x) => x.productId === l.productId && x.size === l.size)?.onHand ?? 0;
    return { ...priced, stock: bag.map((l) => ({ productId: l.productId, size: l.size, here: here(l) })) };
  });
}

/**
 * POS-PAY-07 / POS-BILL-02: completes a sale. Needs this register's open shift (not from an earlier day); tenders
 * must cover the bill exactly (cash gives change); stock, the bill number and the drawer change in one transaction.
 * The same `key` again returns the same bill.
 */
export async function completeSale(deps: SaleDeps, ctx: PosContext, input: { key: unknown; lines: unknown; tenders: unknown }, now = new Date()): Promise<{ sale: PosSale; replay: boolean }> {
  return wrap(async () => {
    if (typeof input.key !== "string" || !SALE_KEY_RE.test(input.key)) throw new SaleInputError("Missing sale key. Reload the register.");
    const prior = await deps.sales.byKey(ctx.device.id, input.key);
    if (prior) return { sale: prior, replay: true };
    const shift = await deps.shifts.openFor(ctx.device.id);
    if (!shift) throw new PosAuthError("conflict", "Open a shift before selling.", 409);
    if (shiftIsStale(shift, now)) throw new PosAuthError("conflict", `This shift is from ${shift.businessDate}. Close it and open a new one.`, 409);
    const bag = parseBag(input.lines);
    const tenders = parseTenders(input.tenders);
    const { location, seller, prefix } = await sellerFor(deps, ctx.storeCode);
    const priced = await price(deps, location.address.state, bag);
    const settled = settle(priced.totals.total, tenders);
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
      lines: priced.lines,
      totals: { ...priced.totals, roundOff: settled.roundOff, payable: settled.payable },
      tenders: settled.tenders,
    };
    try {
      return await deps.sales.complete({ sale, prefix, fy: financialYear(now), shift: { id: shift.id, cashIn: settled.cashIn, amount: settled.payable } });
    } catch (e) {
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
