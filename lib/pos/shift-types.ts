/**
 * POS shifts & cash (POS.md POS-SHIFT-01…05, POS-M1b). Pure — shared by the server and the register screen.
 * Money is integer paise. A shift belongs to ONE register; its cash is the drawer of that register.
 *
 *   expected cash = opening float + paid-in − paid-out − cash drops + cash sales (M1c) − cash refunds (M3)
 *
 * The close is a **blind count**: the person counts and submits before the expected amount is shown. A variance
 * above the store's limit needs a store lead's PIN and a note.
 */
export const DENOMINATIONS = [50_000, 20_000, 10_000, 5_000, 2_000, 1_000] as const; // ₹500 … ₹10 notes
export type Denomination = (typeof DENOMINATIONS)[number];

/** A counted drawer: note counts per denomination + coins (total, paise). */
export interface CashCount {
  notes: Record<string, number>;
  coins: number;
}

export type CashMovementType = "paid_in" | "paid_out" | "drop" | "no_sale";
export const MOVEMENT_LABEL: Record<CashMovementType, string> = {
  paid_in: "Paid in",
  paid_out: "Paid out (petty cash)",
  drop: "Cash drop to safe",
  no_sale: "Drawer opened (no sale)",
};

export interface CashMovement {
  id: string;
  type: CashMovementType;
  /** Paise; 0 for no_sale. */
  amount: number;
  reason: string;
  staffId: string;
  /** Store lead who witnessed a cash drop / approved (second person). */
  approverId: string | null;
  at: string;
}

export interface ShiftClose {
  counted: CashCount;
  countedTotal: number;
  expected: number;
  variance: number;
  note: string;
  closedBy: string;
  approverId: string | null;
  at: string;
}

export interface Shift {
  id: string;
  storeCode: string;
  deviceId: string;
  status: "open" | "closed";
  /** IST date the shift opened ("YYYY-MM-DD") = the business day it belongs to. */
  businessDate: string;
  openedBy: string;
  openedAt: string;
  float: CashCount;
  floatTotal: number;
  /** Float vs the last closed shift's counted cash on this register (null for the first shift). */
  floatDifference: number | null;
  movements: CashMovement[];
  /** Cash taken by sales / given by refunds (filled by M1c / M3; 0 today). */
  cashSales: number;
  cashRefunds: number;
  sales: number;
  close: ShiftClose | null;
  version: number;
}

export const COIN_MAX = 1_000_000; // ₹10,000 of coins
const NOTE_MAX = 10_000;

export class CashCountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CashCountError";
  }
}

/** Validates a count from the client (whole notes, no negatives, known denominations only). */
export function parseCount(raw: unknown): CashCount {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const notesIn = (o.notes && typeof o.notes === "object" ? o.notes : {}) as Record<string, unknown>;
  const notes: Record<string, number> = {};
  for (const [k, v] of Object.entries(notesIn)) {
    if (!(DENOMINATIONS as readonly number[]).includes(Number(k))) throw new CashCountError(`Unknown note ${k.slice(0, 8)}.`);
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > NOTE_MAX) throw new CashCountError("Note counts: whole numbers.");
    if (v > 0) notes[String(Number(k))] = v;
  }
  const coins = o.coins === undefined ? 0 : o.coins;
  if (typeof coins !== "number" || !Number.isInteger(coins) || coins < 0 || coins > COIN_MAX || coins % 100 !== 0) throw new CashCountError("Coins: a whole rupee amount.");
  return { notes, coins };
}

export const countTotal = (c: CashCount) => Object.entries(c.notes).reduce((n, [d, q]) => n + Number(d) * q, 0) + c.coins;

export function expectedCash(s: Pick<Shift, "floatTotal" | "movements" | "cashSales" | "cashRefunds">): number {
  const sum = (t: CashMovementType) => s.movements.filter((m) => m.type === t).reduce((n, m) => n + m.amount, 0);
  return s.floatTotal + sum("paid_in") - sum("paid_out") - sum("drop") + s.cashSales - s.cashRefunds;
}

/** IST business date for a moment. */
export const istDate = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** POS-SHIFT-05: still open on a later business day (it can't keep selling into the next day). */
export const shiftIsStale = (s: Pick<Shift, "status" | "businessDate">, now: Date) => s.status === "open" && s.businessDate < istDate(now);

/** X report (lead only — a cashier who saw the expected total could "count" to it). */
export function xReport(s: Shift) {
  const by = (t: CashMovementType) => s.movements.filter((m) => m.type === t);
  return {
    shiftId: s.id,
    openedAt: s.openedAt,
    float: s.floatTotal,
    paidIn: by("paid_in").reduce((n, m) => n + m.amount, 0),
    paidOut: by("paid_out").reduce((n, m) => n + m.amount, 0),
    drops: by("drop").reduce((n, m) => n + m.amount, 0),
    noSales: by("no_sale").length,
    cashSales: s.cashSales,
    cashRefunds: s.cashRefunds,
    sales: s.sales,
    expectedCash: expectedCash(s),
  };
}

/**
 * What the register shows the cashier for the open shift: the float they counted and their own movements, but
 * never the expected drawer total (blind count, POS-SHIFT-03). Leads read the X report for that.
 */
export function shiftView(s: Shift, now: Date) {
  return {
    id: s.id,
    status: s.status,
    businessDate: s.businessDate,
    openedAt: s.openedAt,
    floatTotal: s.floatTotal,
    floatDifference: s.floatDifference,
    stale: shiftIsStale(s, now),
    movements: s.movements.map((m) => ({ id: m.id, type: m.type, amount: m.amount, reason: m.reason, at: m.at, approved: Boolean(m.approverId) })),
  };
}
export type ShiftView = ReturnType<typeof shiftView>;
