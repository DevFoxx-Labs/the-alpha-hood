import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import type { BagLineInput, SaleBuyer, SaleCustomer, TenderInput } from "./sale-types";

/**
 * POS-M1d records: UPI QR payments waiting for the gateway (POS-PAY-02) and bank deposits of store cash
 * (POS-SHIFT-04). Both are small documents with a version; every change is conditional on the version read.
 */

/** A UPI QR shown to the customer. The bill is made only after the gateway confirms it (never by the cashier). */
export interface PosPayment {
  id: string;
  deviceId: string;
  storeCode: string;
  shiftId: string;
  staffId: string;
  /** The sale key: the bill made from this payment uses it, so it can never be billed twice. */
  key: string;
  lines: BagLineInput[];
  /** Machine tenders the register added before the QR (card / UPI on the machine). Never cash. */
  tenders: Exclude<TenderInput, { type: "cash" } | { type: "upi_qr" }>[];
  /** UPI amount on the QR and the bill total when the QR was made (paise). */
  amount: number;
  total: number;
  /** POS-M2a: resolved when the QR was made (the attach token may expire while the customer pays). */
  customer?: SaleCustomer | null;
  buyer?: SaleBuyer | null;
  /** POS-M2b: coupon and manual discounts as approved when the QR was made. */
  coupon?: string | null;
  adjustments?: unknown;
  approverId?: string | null;
  paymentId: string;
  qr: string;
  status: "pending" | "completed" | "failed" | "expired" | "cancelled" | "refunded" | "refund_due";
  saleId: string | null;
  note: string;
  createdAt: string;
  expiresAt: string;
  version: number;
}

export interface PaymentStore {
  create(p: PosPayment): Promise<PosPayment>;
  get(id: string): Promise<PosPayment | null>;
  byKey(deviceId: string, key: string): Promise<PosPayment | null>;
  list(q: { storeCode?: string; status?: PosPayment["status"][]; limit?: number }): Promise<PosPayment[]>;
  /** Conditional on the version read; null = changed meanwhile. */
  update(id: string, expectedVersion: number, next: PosPayment): Promise<PosPayment | null>;
}

/** POS-SHIFT-04 bank deposit of a store's cash, recorded by a store lead and reconciled by finance. */
export interface PosDeposit {
  id: string;
  storeCode: string;
  /** The business day the cash is from. */
  businessDate: string;
  /** The day it was paid in at the bank. */
  depositedOn: string;
  amount: number;
  bank: string;
  slipNo: string;
  note: string;
  recordedBy: string;
  recordedByName: string;
  recordedAt: string;
  status: "recorded" | "reconciled" | "disputed";
  review: { by: string; at: string; note: string } | null;
  version: number;
}

export class DuplicateDepositError extends Error {
  constructor() {
    super("That slip number is already recorded for this store");
    this.name = "DuplicateDepositError";
  }
}

export interface DepositStore {
  /** Throws DuplicateDepositError for a slip number already recorded at this store. */
  create(d: PosDeposit): Promise<PosDeposit>;
  get(id: string): Promise<PosDeposit | null>;
  list(q: { storeCode?: string; status?: PosDeposit["status"]; from?: string; to?: string; limit?: number }): Promise<PosDeposit[]>;
  update(id: string, expectedVersion: number, next: PosDeposit): Promise<PosDeposit | null>;
}

const clone = <T>(v: T | null | undefined): T | null => (v ? (structuredClone(v) as T) : null);

export function createMemoryPaymentStore(): PaymentStore {
  const rows = new Map<string, PosPayment>();
  return {
    async create(p) {
      if ([...rows.values()].some((x) => x.paymentId === p.paymentId || (x.deviceId === p.deviceId && x.key === p.key && x.status === "pending"))) throw new Error("duplicate payment");
      rows.set(p.id, structuredClone(p));
      return clone(p)!;
    },
    get: async (id) => clone(rows.get(id)),
    byKey: async (deviceId, key) => clone([...rows.values()].filter((x) => x.deviceId === deviceId && x.key === key).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]),
    list: async (q) =>
      [...rows.values()]
        .filter((x) => (!q.storeCode || x.storeCode === q.storeCode) && (!q.status || q.status.includes(x.status)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, Math.min(q.limit ?? 200, 1000))
        .map((x) => clone(x)!),
    async update(id, expectedVersion, next) {
      const cur = rows.get(id);
      if (!cur || cur.version !== expectedVersion) return null;
      rows.set(id, structuredClone(next));
      return clone(next);
    },
  };
}

export function createMemoryDepositStore(): DepositStore {
  const rows = new Map<string, PosDeposit>();
  return {
    async create(d) {
      if ([...rows.values()].some((x) => x.storeCode === d.storeCode && x.slipNo === d.slipNo)) throw new DuplicateDepositError();
      rows.set(d.id, structuredClone(d));
      return clone(d)!;
    },
    get: async (id) => clone(rows.get(id)),
    list: async (q) =>
      [...rows.values()]
        .filter((x) => (!q.storeCode || x.storeCode === q.storeCode) && (!q.status || x.status === q.status) && (!q.from || x.businessDate >= q.from) && (!q.to || x.businessDate <= q.to))
        .sort((a, b) => b.businessDate.localeCompare(a.businessDate) || b.recordedAt.localeCompare(a.recordedAt))
        .slice(0, Math.min(q.limit ?? 200, 1000))
        .map((x) => clone(x)!),
    async update(id, expectedVersion, next) {
      const cur = rows.get(id);
      if (!cur || cur.version !== expectedVersion) return null;
      rows.set(id, structuredClone(next));
      return clone(next);
    },
  };
}

export function resolvePayments(env: Env = process.env): PaymentStore {
  const db = dbStores(env);
  if (db) return db.posPayments;
  if (mockDataAllowed(env)) return devSingleton("pos-payments", createMemoryPaymentStore);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("POS payments");
  };
  return { create: fail, get: fail, byKey: fail, list: fail, update: fail };
}

export function resolveDeposits(env: Env = process.env): DepositStore {
  const db = dbStores(env);
  if (db) return db.deposits;
  if (mockDataAllowed(env)) return devSingleton("pos-deposits", createMemoryDepositStore);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("Bank deposits");
  };
  return { create: fail, get: fail, list: fail, update: fail };
}
