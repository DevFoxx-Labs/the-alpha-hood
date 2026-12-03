import { randomBytes } from "node:crypto";
import { PosAuthError, type PosContext } from "./auth";
import { type DepositStore, DuplicateDepositError, type PaymentStore, type PosDeposit } from "./records-store";
import type { SaleStore } from "./sale-store";
import type { PosReturnStore } from "./return-store";
import { istDate } from "./shift-types";
import type { ShiftStore } from "./shift-store";

/**
 * POS-SHIFT-04 bank deposits + POS-RPT-01 store day. A store lead records each bank deposit of store cash (amount,
 * bank, slip number — once per slip per store); finance / the owner reconciles it against the cash the shifts took.
 * A recorded deposit is never edited: a wrong one is marked "disputed" with a note and a new one is recorded.
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLIP_RE = /^[A-Za-z0-9/-]{3,40}$/;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

export async function recordDeposit(deps: { deposits: DepositStore }, ctx: PosContext, input: { businessDate: unknown; depositedOn: unknown; amount: unknown; bank: unknown; slipNo: unknown; note?: unknown }, now = new Date()): Promise<PosDeposit> {
  const today = istDate(now);
  const businessDate = typeof input.businessDate === "string" && DATE_RE.test(input.businessDate) ? input.businessDate : "";
  const depositedOn = typeof input.depositedOn === "string" && DATE_RE.test(input.depositedOn) ? input.depositedOn : "";
  if (!businessDate || !depositedOn || businessDate > today || depositedOn > today || depositedOn < businessDate) throw new PosAuthError("invalid_input", "Dates: the cash day, and the bank day on or after it (not in the future).", 422);
  const amount = input.amount;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0 || amount % 100 !== 0 || amount > 50_00_000_00) throw new PosAuthError("invalid_input", "Amount: whole rupees, more than ₹0.", 422);
  const bank = clean(input.bank, 60);
  const slipNo = clean(input.slipNo, 40).toUpperCase();
  if (bank.length < 2) throw new PosAuthError("invalid_input", "Which bank / branch?", 422);
  if (!SLIP_RE.test(slipNo)) throw new PosAuthError("invalid_input", "Slip number: 3–40 letters, digits, / or -.", 422);
  const d: PosDeposit = {
    id: `dep_${randomBytes(10).toString("hex")}`,
    storeCode: ctx.storeCode,
    businessDate,
    depositedOn,
    amount,
    bank,
    slipNo,
    note: clean(input.note, 200),
    recordedBy: ctx.staff.id,
    recordedByName: ctx.staff.name,
    recordedAt: now.toISOString(),
    status: "recorded",
    review: null,
    version: 1,
  };
  try {
    return await deps.deposits.create(d);
  } catch (e) {
    if (e instanceof DuplicateDepositError) throw new PosAuthError("conflict", "That slip number is already recorded for this store.", 409);
    throw e;
  }
}

export class DepositReviewError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "DepositReviewError";
  }
}

/** Finance / owner: reconciled (matches the bank statement) or disputed (with a note). Once per deposit. */
export async function reviewDeposit(deps: { deposits: DepositStore }, input: { id: unknown; outcome: unknown; note?: unknown; by: string }, now = new Date()): Promise<PosDeposit> {
  const d = typeof input.id === "string" && /^dep_[a-f0-9]{20}$/.test(input.id) ? await deps.deposits.get(input.id) : null;
  if (!d) throw new DepositReviewError("Deposit not found.", 404);
  if (input.outcome !== "reconciled" && input.outcome !== "disputed") throw new DepositReviewError("Choose reconciled or disputed.", 422);
  const note = clean(input.note, 200);
  if (input.outcome === "disputed" && note.length < 3) throw new DepositReviewError("Say what doesn't match.", 422);
  if (d.status !== "recorded") throw new DepositReviewError("This deposit was already reviewed.", 409);
  const saved = await deps.deposits.update(d.id, d.version, { ...d, status: input.outcome, review: { by: input.by, at: now.toISOString(), note }, version: d.version + 1 });
  if (!saved) throw new DepositReviewError("It changed meanwhile. Reload.", 409);
  return saved;
}

/**
 * POS-RPT-01 store day (≤ 5 numbers + one work queue): sales, bills, average bill, units per bill, cash in the
 * drawers now; queue = shifts open from an earlier day, UPI payments to refund, deposits to reconcile, voids today.
 */
export async function storeDay(deps: { sales: SaleStore; shifts: ShiftStore; payments: PaymentStore; deposits: DepositStore; returns?: PosReturnStore }, q: { storeCode?: string; date?: string }, now = new Date()) {
  const date = q.date && DATE_RE.test(q.date) ? q.date : istDate(now);
  const [sales, open, payments, deposits, closedToday] = await Promise.all([
    deps.sales.list({ storeCode: q.storeCode, from: date, to: date, limit: 1000 }),
    deps.shifts.list({ storeCode: q.storeCode, status: "open", limit: 200 }),
    deps.payments.list({ storeCode: q.storeCode, status: ["refund_due"], limit: 100 }),
    deps.deposits.list({ storeCode: q.storeCode, status: "recorded", limit: 100 }),
    deps.shifts.list({ storeCode: q.storeCode, status: "closed", from: date, to: date, limit: 200 }),
  ]);
  const returnsToday = deps.returns ? await deps.returns.list({ storeCode: q.storeCode, from: date, to: date, limit: 1000 }) : [];
  const returnsDue = deps.returns ? (await deps.returns.list({ storeCode: q.storeCode, limit: 300 })).filter((r) => r.refunds.some((p) => p.type === "upi_qr" && p.status === "refund_due")) : [];
  const done = sales.filter((s) => s.status === "completed");
  const voided = sales.filter((s) => s.status === "voided");
  const revenue = done.reduce((n, s) => n + s.totals.payable, 0);
  const units = done.reduce((n, s) => n + s.totals.items, 0);
  const tender = (t: string) => done.reduce((n, s) => n + s.tenders.filter((x) => x.type === t).reduce((m, x) => m + x.amount, 0), 0);
  const drawers = open.map((s) => s.floatTotal + s.movements.reduce((n, m) => n + (m.type === "paid_in" ? m.amount : m.type === "paid_out" || m.type === "drop" ? -m.amount : 0), 0) + s.cashSales - s.cashRefunds);
  return {
    date,
    kpis: {
      sales: revenue - returnsToday.reduce((n, r) => n + r.totals.refunded, 0),
      bills: done.length,
      averageBill: done.length ? Math.round(revenue / done.length) : 0,
      unitsPerBill: done.length ? Math.round((units / done.length) * 10) / 10 : 0,
      cashInDrawers: drawers.reduce((n, v) => n + v, 0),
    },
    tenders: { cash: tender("cash"), card: tender("card"), upiMachine: tender("upi_edc"), upiQr: tender("upi_qr") },
    cashTaken: closedToday.reduce((n, s) => n + s.cashSales - s.cashRefunds, 0) + open.filter((s) => s.businessDate === date).reduce((n, s) => n + s.cashSales - s.cashRefunds, 0),
    queue: [
      ...open.filter((s) => s.businessDate < istDate(now)).map((s) => ({ kind: "stale_shift" as const, id: s.id, storeCode: s.storeCode, text: `A register shift is still open from ${s.businessDate} — close it.` })),
      ...payments.map((p) => ({ kind: "refund_due" as const, id: p.id, storeCode: p.storeCode, text: `UPI ₹${(p.amount / 100).toFixed(2)} was paid but not billed — refund it from the gateway.` })),
      ...deposits.map((d) => ({ kind: "deposit" as const, id: d.id, storeCode: d.storeCode, text: `Bank deposit ${d.slipNo} (₹${(d.amount / 100).toFixed(0)}, cash of ${d.businessDate}) to reconcile.` })),
      ...done
        .filter((s) => s.manual && s.manual.total > 0)
        .map((s) => ({ kind: "discount" as const, id: s.id, storeCode: s.storeCode, text: `Bill ${s.number}: ₹${(s.manual!.total / 100).toFixed(0)} off by hand (${(s.manual!.shareBp / 100).toFixed(1)}%)${s.manual!.approverName ? `, approved by ${s.manual!.approverName}` : ""}.` })),
      ...returnsDue.map((r) => ({ kind: "refund_due" as const, id: r.id, storeCode: r.storeCode, text: `Credit note ${r.number}: the UPI refund didn't go through — refund it from the gateway dashboard.` })),
      ...returnsToday.map((r) => ({ kind: "return" as const, id: r.id, storeCode: r.storeCode, text: `Credit note ${r.number} on bill ${r.saleNumber}: ₹${(r.totals.refunded / 100).toFixed(0)} back (${r.lines.map((l) => `${l.qty} ${l.condition}`).join(", ")}), by ${r.staffName}.` })),
      ...voided.map((s) => ({ kind: "void" as const, id: s.id, storeCode: s.storeCode, text: `Bill ${s.number} voided by ${s.void?.byName ?? "—"}: ${s.void?.reason ?? ""}` })),
    ],
  };
}
