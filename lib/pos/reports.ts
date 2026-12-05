import type { CommerceAdapter } from "@/lib/commerce/types";
import type { Order } from "@/lib/orders/store";
import { csvCell } from "@/lib/security/csv-cell";
import type { DepositStore } from "./records-store";
import type { PosReturnStore } from "./return-store";
import type { PosReturn } from "./return-types";
import type { SaleStore } from "./sale-store";
import type { PosSale } from "./sale-types";
import type { ShiftStore } from "./shift-store";
import type { Shift } from "./shift-types";

/**
 * POS-M5 reports & loss prevention (POS-RPT-02…06) — the one place the store numbers are computed, for the admin
 * pages and the CSV exports. Read-only. Money in paise; days are IST business days ("YYYY-MM-DD").
 *
 * - Sales: by store / register / cashier / salesperson / hour / category / product / size; payment mix; store vs web;
 *   customer attach rate. Voided bills are left out; returns (credit notes) are subtracted on their own day.
 * - Shifts & cash: Z history, cash difference per cashier, cash taken vs bank deposits per store and day.
 * - Exceptions: hand discounts / price overrides, voids, drawer opened without a sale, returns (and returns of items
 *   the same person sold), refunds per person.
 * - GST (GSTR-1 helper): B2C rate-wise, B2B invoice-wise, HSN summary, credit notes, document series (first / last /
 *   count / voided) — per store GSTIN and month. CA to confirm the format; not tax advice.
 * - Commission: per salesperson, sales minus the returns of their lines.
 */
export interface ReportDeps {
  sales: SaleStore;
  returns: PosReturnStore;
  shifts: ShiftStore;
  deposits: DepositStore;
  commerce: Pick<CommerceAdapter, "getProductById">;
  /** Online orders in the period (web vs store split); absent = no split. */
  webOrders?: () => Promise<Order[]>;
}

export interface Period {
  storeCode?: string;
  from: string;
  to: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const istDay = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10);
const istHour = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).getUTCHours();

/** A valid period of at most 93 days (defaults: the last 7 days). */
export function parsePeriod(q: { store?: string | null; from?: string | null; to?: string | null }, now = new Date()): Period {
  const today = istDay(now.toISOString());
  let to = q.to && DATE_RE.test(q.to) ? q.to : today;
  let from = q.from && DATE_RE.test(q.from) ? q.from : istDay(new Date(now.getTime() - 6 * 86_400_000).toISOString());
  if (from > to) [from, to] = [to, from];
  if (Date.parse(to) - Date.parse(from) > 92 * 86_400_000) from = istDay(new Date(Date.parse(to) - 92 * 86_400_000).toISOString());
  const store = q.store && /^[A-Z]{2,4}-\d{2}$/.test(q.store) ? q.store : undefined;
  return { storeCode: store, from, to };
}

async function load(deps: ReportDeps, p: Period) {
  const [sales, returns] = await Promise.all([deps.sales.list({ storeCode: p.storeCode, from: p.from, to: p.to, limit: 1000 }), deps.returns.list({ storeCode: p.storeCode, from: p.from, to: p.to, limit: 1000 })]);
  return { sales, done: sales.filter((s) => s.status === "completed"), voided: sales.filter((s) => s.status === "voided"), returns };
}

type Bucket = { key: string; label: string; bills: number; units: number; sales: number; returns: number; net: number };
const add = (m: Map<string, Bucket>, key: string, label: string, f: Partial<Omit<Bucket, "key" | "label">>) => {
  const b = m.get(key) ?? { key, label, bills: 0, units: 0, sales: 0, returns: 0, net: 0 };
  b.bills += f.bills ?? 0;
  b.units += f.units ?? 0;
  b.sales += f.sales ?? 0;
  b.returns += f.returns ?? 0;
  b.net = b.sales - b.returns;
  m.set(key, b);
};
const list = (m: Map<string, Bucket>) => [...m.values()].sort((a, b) => b.net - a.net);

/** POS-RPT-02 sales. */
export async function salesReport(deps: ReportDeps, p: Period) {
  const { done, voided, returns } = await load(deps, p);
  const categories = new Map<string, string>();
  for (const id of new Set(done.flatMap((s) => s.lines.map((l) => l.productId)))) categories.set(id, (await deps.commerce.getProductById(id))?.category ?? "other");
  const by = { store: new Map<string, Bucket>(), register: new Map<string, Bucket>(), cashier: new Map<string, Bucket>(), salesperson: new Map<string, Bucket>(), hour: new Map<string, Bucket>(), category: new Map<string, Bucket>(), product: new Map<string, Bucket>(), size: new Map<string, Bucket>() };
  const tenders: Record<string, number> = {};
  for (const s of done) {
    const bill = { bills: 1, units: s.totals.items, sales: s.totals.payable };
    add(by.store, s.storeCode, s.seller.storeName, bill);
    add(by.register, s.deviceId, `${s.storeCode} · ${s.deviceId.slice(-6)}`, bill);
    add(by.cashier, s.cashierId, s.cashierName, bill);
    add(by.hour, String(istHour(s.createdAt)).padStart(2, "0"), `${String(istHour(s.createdAt)).padStart(2, "0")}:00`, bill);
    for (const l of s.lines) {
      const line = { units: l.qty, sales: l.net };
      add(by.salesperson, l.salespersonId ?? s.cashierId, l.salespersonName ?? s.cashierName, line);
      add(by.category, categories.get(l.productId) ?? "other", categories.get(l.productId) ?? "other", line);
      add(by.product, l.productId, l.title, line);
      add(by.size, l.size, l.size, line);
    }
    for (const t of s.tenders) tenders[t.type] = (tenders[t.type] ?? 0) + t.amount;
  }
  for (const r of returns) {
    add(by.store, r.storeCode, r.storeCode, { returns: r.totals.refunded });
    add(by.cashier, r.staffId, r.staffName, { returns: r.totals.refunded });
    for (const l of r.lines) {
      add(by.product, l.productId, l.title, { returns: l.value });
      add(by.size, l.size, l.size, { returns: l.value });
      add(by.category, categories.get(l.productId) ?? "other", categories.get(l.productId) ?? "other", { returns: l.value });
    }
  }
  const salesTotal = done.reduce((n, s) => n + s.totals.payable, 0);
  const returnsTotal = returns.reduce((n, r) => n + r.totals.refunded, 0);
  let web: { orders: number; revenue: number } | null = null;
  if (deps.webOrders) {
    const orders = (await deps.webOrders()).filter((o) => o.status === "confirmed" && istDay(o.createdAt) >= p.from && istDay(o.createdAt) <= p.to);
    web = { orders: orders.length, revenue: orders.reduce((n, o) => n + o.pricing.total, 0) };
  }
  return {
    period: p,
    totals: { bills: done.length, voided: voided.length, units: done.reduce((n, s) => n + s.totals.items, 0), sales: salesTotal, returns: returnsTotal, net: salesTotal - returnsTotal, averageBill: done.length ? Math.round(salesTotal / done.length) : 0, attachRate: done.length ? Math.round((done.filter((s) => s.customer).length * 100) / done.length) : 0 },
    tenders,
    web,
    by: Object.fromEntries(Object.entries(by).map(([k, m]) => [k, list(m).slice(0, 100)])) as Record<keyof typeof by, Bucket[]>,
  };
}

/** POS-RPT-03 Z history, cash difference per cashier, and cash taken vs bank deposits per store and day. */
export async function cashReport(deps: ReportDeps, p: Period) {
  const shifts = (await deps.shifts.list({ storeCode: p.storeCode, status: "closed", from: p.from, to: p.to, limit: 1000 })) as Shift[];
  const deposits = await deps.deposits.list({ storeCode: p.storeCode, from: p.from, to: p.to, limit: 1000 });
  const people = new Map<string, { staffId: string; shifts: number; variance: number; short: number; over: number; worst: number }>();
  for (const s of shifts) {
    const v = s.close?.variance ?? 0;
    const who = s.close?.closedBy ?? s.openedBy;
    const x = people.get(who) ?? { staffId: who, shifts: 0, variance: 0, short: 0, over: 0, worst: 0 };
    x.shifts++;
    x.variance += v;
    if (v < 0) x.short++;
    if (v > 0) x.over++;
    if (Math.abs(v) > Math.abs(x.worst)) x.worst = v;
    people.set(who, x);
  }
  const days = new Map<string, { storeCode: string; day: string; cashTaken: number; deposited: number }>();
  for (const s of shifts) {
    const k = `${s.storeCode}|${s.businessDate}`;
    const d = days.get(k) ?? { storeCode: s.storeCode, day: s.businessDate, cashTaken: 0, deposited: 0 };
    d.cashTaken += s.cashSales - s.cashRefunds;
    days.set(k, d);
  }
  for (const dep of deposits) {
    const k = `${dep.storeCode}|${dep.businessDate}`;
    const d = days.get(k) ?? { storeCode: dep.storeCode, day: dep.businessDate, cashTaken: 0, deposited: 0 };
    if (dep.status !== "disputed") d.deposited += dep.amount;
    days.set(k, d);
  }
  return {
    period: p,
    shifts: shifts.map((s) => ({ id: s.id, storeCode: s.storeCode, day: s.businessDate, openedBy: s.openedBy, closedBy: s.close?.closedBy ?? null, expected: s.close?.expected ?? 0, counted: s.close?.countedTotal ?? 0, variance: s.close?.variance ?? 0, approvedBy: s.close?.approverId ?? null })),
    perCashier: [...people.values()].sort((a, b) => a.variance - b.variance),
    depositsVsCash: [...days.values()].map((d) => ({ ...d, gap: d.cashTaken - d.deposited })).sort((a, b) => b.day.localeCompare(a.day) || a.storeCode.localeCompare(b.storeCode)),
  };
}

export type ExceptionKind = "discount" | "override" | "void" | "no_sale" | "return" | "own_sale_return" | "big_cash_refund" | "staff_purchase";

export interface ExceptionRow {
  kind: ExceptionKind;
  at: string;
  storeCode: string;
  staffId: string;
  staffName: string;
  approverId: string | null;
  amount: number;
  ref: string;
  note: string;
}

/** POS-RPT-04 exceptions (loss prevention), newest first, with totals per person. Times are the server's (IST shown). */
export async function exceptionsReport(deps: ReportDeps, p: Period) {
  const { done, voided, returns } = await load(deps, p);
  const shifts = (await deps.shifts.list({ storeCode: p.storeCode, from: p.from, to: p.to, limit: 1000 })) as Shift[];
  const rows: ExceptionRow[] = [];
  for (const s of done) {
    if (s.staffPurchase) {
      rows.push({ kind: "staff_purchase", at: s.createdAt, storeCode: s.storeCode, staffId: s.staffPurchase.buyerId, staffName: s.staffPurchase.buyerName, approverId: s.staffPurchase.approverId, amount: s.totals.payable, ref: s.number, note: `${s.staffPurchase.percent}% staff discount · rung by ${s.cashierName}` });
      continue;
    }
    if (s.manual && s.manual.total > 0) {
      const override = s.manual.items.some((i) => i.kind === "price");
      rows.push({ kind: override ? "override" : "discount", at: s.createdAt, storeCode: s.storeCode, staffId: s.manual.byId, staffName: s.cashierName, approverId: s.manual.approverId, amount: s.manual.total, ref: s.number, note: s.manual.items.map((i) => i.reason).join(", ") });
    }
  }
  for (const s of voided) rows.push({ kind: "void", at: s.void?.at ?? s.createdAt, storeCode: s.storeCode, staffId: s.void?.by ?? s.cashierId, staffName: s.void?.byName ?? s.cashierName, approverId: s.void?.approverId ?? null, amount: s.totals.payable, ref: s.number, note: s.void?.reason ?? "" });
  for (const sh of shifts) for (const m of sh.movements) if (m.type === "no_sale") rows.push({ kind: "no_sale", at: m.at, storeCode: sh.storeCode, staffId: m.staffId, staffName: m.staffId, approverId: null, amount: 0, ref: sh.id, note: m.reason });
  const soldBy = new Map<string, PosSale>();
  for (const r of returns) {
    if (!soldBy.has(r.saleId)) {
      const sale = await deps.sales.get(r.saleId);
      if (sale) soldBy.set(r.saleId, sale);
    }
    const sale = soldBy.get(r.saleId);
    const own = sale && (sale.cashierId === r.staffId || sale.lines.some((l) => l.salespersonId === r.staffId));
    const cash = r.refunds.reduce((n, x) => n + (x.type === "cash" ? x.amount : 0), 0);
    rows.push({ kind: own ? "own_sale_return" : cash > 2_000_00 ? "big_cash_refund" : "return", at: r.createdAt, storeCode: r.storeCode, staffId: r.staffId, staffName: r.staffName, approverId: r.approverId, amount: r.totals.refunded, ref: r.number, note: `on ${r.saleNumber} · ${r.reason}` });
  }
  rows.sort((a, b) => b.at.localeCompare(a.at));
  const perPerson = new Map<string, { staffId: string; staffName: string; counts: Partial<Record<ExceptionKind, number>>; amount: number }>();
  for (const r of rows) {
    const x = perPerson.get(r.staffId) ?? { staffId: r.staffId, staffName: r.staffName, counts: {}, amount: 0 };
    x.counts[r.kind] = (x.counts[r.kind] ?? 0) + 1;
    x.amount += r.amount;
    if (x.staffName === x.staffId && r.staffName !== r.staffId) x.staffName = r.staffName;
    perPerson.set(r.staffId, x);
  }
  return { period: p, rows: rows.slice(0, 500), perPerson: [...perPerson.values()].sort((a, b) => b.amount - a.amount) };
}

/** POS-RPT-06 commission base per salesperson: their lines' sales minus the returns of those lines. */
export async function commissionReport(deps: ReportDeps, p: Period) {
  const { done, returns } = await load(deps, p);
  const m = new Map<string, { staffId: string; name: string; units: number; sales: number; returns: number; net: number }>();
  const lineOwner = new Map<string, string>();
  for (const s of done)
    s.lines.forEach((l, i) => {
      const id = l.salespersonId ?? s.cashierId;
      lineOwner.set(`${s.id}#${i}`, id);
      const x = m.get(id) ?? { staffId: id, name: l.salespersonName ?? s.cashierName, units: 0, sales: 0, returns: 0, net: 0 };
      x.units += l.qty;
      x.sales += l.net;
      x.net = x.sales - x.returns;
      m.set(id, x);
    });
  for (const r of returns)
    for (const l of r.lines) {
      let id = lineOwner.get(`${r.saleId}#${l.line}`);
      if (!id) {
        const sale = await deps.sales.get(r.saleId);
        id = sale?.lines[l.line]?.salespersonId ?? sale?.cashierId;
      }
      if (!id) continue;
      const x = m.get(id) ?? { staffId: id, name: id, units: 0, sales: 0, returns: 0, net: 0 };
      x.returns += l.value;
      x.net = x.sales - x.returns;
      m.set(id, x);
    }
  return { period: p, people: [...m.values()].sort((a, b) => b.net - a.net) };
}

// ── GST (POS-RPT-05) ──────────────────────────────────────────────────────────────────────────────

/** A store's GST month: B2C rate-wise, B2B invoice-wise, HSN summary, credit notes, document series. */
export async function gstReport(deps: ReportDeps, storeCode: string, month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("month");
  const from = `${month}-01`;
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const to = `${month}-${String(last).padStart(2, "0")}`;
  const p = { storeCode, from, to };
  const { sales, done, returns } = await load(deps, p);
  const gstin = done[0]?.seller.gstin ?? sales[0]?.seller.gstin ?? "";
  const b2cRate = new Map<number, { rate: number; taxable: number; cgst: number; sgst: number; value: number }>();
  const hsn = new Map<string, { hsn: string; rate: number; qty: number; taxable: number; cgst: number; sgst: number; value: number }>();
  const b2b: { number: string; date: string; buyerGstin: string; buyer: string; value: number; taxable: number; cgst: number; sgst: number; placeOfSupply: string }[] = [];
  for (const s of done) {
    if (s.buyer) b2b.push({ number: s.number, date: istDay(s.createdAt), buyerGstin: s.buyer.gstin, buyer: s.buyer.legalName, value: s.totals.total, taxable: s.totals.taxable, cgst: s.totals.cgst, sgst: s.totals.sgst, placeOfSupply: s.placeOfSupply });
    for (const l of s.lines) {
      if (!s.buyer) {
        const r = b2cRate.get(l.gstRate) ?? { rate: l.gstRate, taxable: 0, cgst: 0, sgst: 0, value: 0 };
        r.taxable += l.taxable;
        r.cgst += l.cgst;
        r.sgst += l.sgst;
        r.value += l.net;
        b2cRate.set(l.gstRate, r);
      }
      const k = `${l.hsn}|${l.gstRate}`;
      const h = hsn.get(k) ?? { hsn: l.hsn, rate: l.gstRate, qty: 0, taxable: 0, cgst: 0, sgst: 0, value: 0 };
      h.qty += l.qty;
      h.taxable += l.taxable;
      h.cgst += l.cgst;
      h.sgst += l.sgst;
      h.value += l.net;
      hsn.set(k, h);
    }
  }
  const series = (numbers: string[], cancelled: number) => {
    const sorted = [...numbers].sort();
    return { first: sorted[0] ?? null, last: sorted.at(-1) ?? null, total: sorted.length, cancelled };
  };
  return {
    storeCode,
    gstin,
    month,
    b2c: [...b2cRate.values()].sort((a, b) => a.rate - b.rate),
    b2b,
    hsn: [...hsn.values()].sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate),
    creditNotes: returns.map((r: PosReturn) => ({ number: r.number, date: istDay(r.createdAt), against: r.saleNumber, value: r.totals.value, taxable: r.totals.taxable, cgst: r.totals.cgst, sgst: r.totals.sgst })),
    documents: { invoices: series(sales.map((s) => s.number), sales.filter((s) => s.status === "voided").length), creditNotes: series(returns.map((r) => r.number), 0) },
  };
}

const inr = (p: number) => (p / 100).toFixed(2);

/** GSTR-1 helper CSV (formula-injection safe): one file, a section column per table. */
export function gstCsv(g: Awaited<ReturnType<typeof gstReport>>): string {
  const rows: unknown[][] = [["section", "gstin", "month", "ref", "date", "counterparty_gstin", "counterparty", "hsn", "rate", "qty", "value_inr", "taxable_inr", "cgst_inr", "sgst_inr", "note"]];
  for (const r of g.b2c) rows.push(["B2C", g.gstin, g.month, "", "", "", "", "", r.rate, "", inr(r.value), inr(r.taxable), inr(r.cgst), inr(r.sgst), "place of supply = store state"]);
  for (const r of g.b2b) rows.push(["B2B", g.gstin, g.month, r.number, r.date, r.buyerGstin, r.buyer, "", "", "", inr(r.value), inr(r.taxable), inr(r.cgst), inr(r.sgst), `POS ${r.placeOfSupply}`]);
  for (const r of g.hsn) rows.push(["HSN", g.gstin, g.month, "", "", "", "", r.hsn, r.rate, r.qty, inr(r.value), inr(r.taxable), inr(r.cgst), inr(r.sgst), ""]);
  for (const r of g.creditNotes) rows.push(["CDNR/CDNUR", g.gstin, g.month, r.number, r.date, "", "", "", "", "", inr(r.value), inr(r.taxable), inr(r.cgst), inr(r.sgst), `against ${r.against}`]);
  const d = g.documents;
  rows.push(["DOCS", g.gstin, g.month, `${d.invoices.first ?? ""}..${d.invoices.last ?? ""}`, "", "", "Invoices", "", "", d.invoices.total, "", "", "", "", `cancelled ${d.invoices.cancelled}`]);
  rows.push(["DOCS", g.gstin, g.month, `${d.creditNotes.first ?? ""}..${d.creditNotes.last ?? ""}`, "", "", "Credit notes", "", "", d.creditNotes.total, "", "", "", "", ""]);
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}
