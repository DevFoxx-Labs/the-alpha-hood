import type { Attribution } from "@/lib/analytics/attribution";
import { randomBytes } from "node:crypto";
import type { Address } from "@/lib/checkout/address";
import type { Paise } from "@/lib/format";
import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import type { PaymentMethod, PriceBreakdown } from "@/lib/pricing/price-cart";
import { formatDocumentNumber, seriesCounter } from "./document-series";
import type { SalesChannel } from "@/lib/pricing/channel";
import { DEFAULT_WAREHOUSE_CODE } from "@/lib/locations/types";

/**
 * Orders (CHK-09, ORD-01 statuses start here). In-memory for dev/preview; the platform / database replaces it.
 * Uniqueness that a database would enforce with UNIQUE indexes is enforced here too: order number,
 * (customer, idempotency key), gateway payment id, processed webhook event id.
 * Status changes go through `transition`, a conditional update (from → to) — never a blind write.
 */
export type OrderStatus = "pending_payment" | "payment_failed" | "expired" | "confirmed" | "needs_review";

/** ORD-01 fulfilment state machine (see lib/orders/lifecycle.ts for the allowed transitions). */
export type FulfilmentStatus =
  | "placed"
  | "confirmed"
  | "packed"
  | "shipped"
  | "out_for_delivery"
  | "delivered"
  | "cancelled"
  | "rto"
  | "returned";

export interface TimelineEvent {
  status: FulfilmentStatus | "payment_failed" | "refund" | "return_requested" | "return_completed";
  at: string;
  note?: string;
}

export interface Refund {
  id: string;
  /** Idempotency reference, e.g. `cancel:AH…` or `return:RT…` (UNIQUE per order). */
  reference: string;
  amount: Paise;
  /** `coins` / `gift_card` = value returned to the instrument it was paid with (M9 part 2 tenders). */
  to: "source" | "upi" | "store_credit" | "coins" | "gift_card" | "store_cash";
  status: "processing" | "completed" | "payout_pending";
  createdAt: string;
}

export interface OrderLine {
  lineId: string;
  productId: string;
  handle?: string;
  title: string;
  colour: string;
  size: string;
  quantity: number;
  image: { art: string; colour: string; alt: string };
  net: Paise;
  unitMrp: Paise;
  unitPrice: Paise;
  gstRate: number;
  gst: Paise;
  /** HSN on the tax invoice (absent on orders placed before 2026-11-25). */
  hsn?: string;
}

export interface PaymentAttempt {
  paymentId: string;
  amount: Paise;
  status: "pending" | "succeeded" | "failed" | "expired";
  createdAt: string;
  /** The gateway's hosted payment page (absolute https URL, allow-listed host); absent for the demo gateway. */
  payUrl?: string;
}

export interface Order {
  id: string;
  number: string;
  customerId: string;
  cartId: string | null;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  attempts: PaymentAttempt[];
  lines: OrderLine[];
  pricing: PriceBreakdown;
  address: Address;
  delivery: { speed: "standard" | "express"; by: string | null };
  couponCode: string | null;
  codRisk: { score: number; needsConfirmation: boolean } | null;
  idempotencyKey: string;
  createdAt: string;
  confirmedAt: string | null;
  notes: string[];
  fulfilment: FulfilmentStatus;
  timeline: TimelineEvent[];
  tracking: { courier: string; awb: string } | null;
  deliveredAt: string | null;
  refunds: Refund[];
  /** Units per line already returned or in an open return (prevents returning more than bought). */
  returnedQty: Record<string, number>;
  /** GST invoice, issued at dispatch (CHK-10). */
  invoice: { number: string; issuedAt: string } | null;
  /** ADM-03 on hold (e.g. high-risk COD awaiting confirmation): can't be packed. */
  hold?: { reason: string; by: string; at: string } | null;
  /** ANL-01 consent snapshot at placement; null = no analytics/ads consent → no server events. */
  attribution?: Attribution | null;
  /** LOY-01 Alpha Club snapshot at placement (return window + earn rate the order was bought under). */
  club?: { tier: "member" | "elite" | "legend"; earnPercent: number; returnWindowDays: number } | null;
  /**
   * CHK-05 / PROMO-06 tenders: value paid with Hood Coins, a gift card or store credit (payment instruments —
   * the invoice and GST stay on the full `pricing.total`). `payable` is what the gateway / courier collects.
   */
  tenders?: OrderTenders | null;
  payable?: Paise;
  /** Tender hold state: debited at placement, released if the payment fails / expires or the order is cancelled. */
  tenderHold?: { seq: number; held: boolean } | null;
  /**
   * HQ-01 (OMNICHANNEL.md): where the sale happened and where it ships from. Absent on orders placed before
   * 2026-11-30 = a web order shipped from WH-01 (read through `orderChannel()`, never directly).
   * - `channel`: "web" (website) | "pos" (store counter; POS-M1).
   * - `soldAt`: location code of the store that sold it (null for web; set for POS and endless-aisle sales).
   * - `fulfilledFrom`: location code whose stock it uses (WH-01 today).
   */
  channel?: SalesChannel;
  soldAt?: string | null;
  fulfilledFrom?: string | null;
  /**
   * POS-SALE-10 click & collect (M7c): the customer collects at this store instead of a delivery. Stock is taken
   * from the store's shelf (stock ledger), not the online warehouse. `fulfilment` reuses the delivery states:
   * `packed` = ready for pickup, `delivered` = collected (so returns, coins and reviews work unchanged).
   */
  collect?: OrderCollect | null;
}

export interface OrderCollect {
  storeCode: string;
  storeName: string;
  /** Store stock currently taken for this order (released on payment failure / cancel / not collected). */
  stockHeld: boolean;
  /** Increments on every hold, so each hold / release has its own idempotent ledger reference. */
  holdSeq: number;
  readyAt: string | null;
  /** Ready orders not collected by then are cancelled and refunded. */
  collectBy: string | null;
  collectedAt: string | null;
  /** POS staff id who handed it over. */
  handedOverBy: string | null;
}

/** The store whose pickup queue shows this order (open click & collect orders only), or null. */
export function pickupStoreOf(o: Pick<Order, "collect" | "status" | "fulfilment">): string | null {
  return o.collect && o.status === "confirmed" && (o.fulfilment === "confirmed" || o.fulfilment === "packed") ? o.collect.storeCode : null;
}

/** HQ-01: the channel fields with the defaults for older orders — the one reader for reports and the POS. */
export function orderChannel(o: Pick<Order, "channel" | "soldAt" | "fulfilledFrom">): { channel: SalesChannel; soldAt: string | null; fulfilledFrom: string } {
  return { channel: o.channel ?? "web", soldAt: o.soldAt ?? null, fulfilledFrom: o.fulfilledFrom ?? DEFAULT_WAREHOUSE_CODE };
}

export interface OrderTenders {
  /** Whole coins (1 coin = ₹1 = 100 paise). */
  coins: number;
  giftCard: { hash: string; last4: string; amount: Paise } | null;
  storeCredit: Paise;
  /** Sum in paise. */
  total: Paise;
}

/** What the customer pays by gateway / at the door (total minus tenders). */
export function orderPayable(o: Pick<Order, "payable" | "pricing">): Paise {
  return o.payable ?? o.pricing.total;
}

export interface OrderStore {
  create(order: Omit<Order, "id" | "number">): Promise<Order>;
  get(number: string): Promise<Order | null>;
  byIdempotency(customerId: string, key: string): Promise<Order | null>;
  byPaymentId(paymentId: string): Promise<Order | null>;
  listByStatus(status: OrderStatus): Promise<Order[]>;
  listByCustomer(customerId: string): Promise<Order[]>;
  /** M7c: open click & collect orders of one store (`pickupStoreOf`), oldest first. */
  listPickups(storeCode: string): Promise<Order[]>;
  /** Recent orders for dev tools. */
  listRecent(limit: number): Promise<Order[]>;
  /**
   * Next number in a gap-free GST document series (BILL-02, `lib/orders/document-series.ts`): online invoices
   * (`INV`), credit notes (`CN`), later each store's POS bills. Unique and consecutive per prefix + financial year,
   * at most 16 characters.
   */
  nextDocumentNumber(prefix: string, financialYear: string): Promise<string>;
  /** Conditional update: applies only if the current status is in `from`. Returns the order or null. */
  transition(number: string, from: OrderStatus[], to: OrderStatus, patch?: (o: Order) => void): Promise<Order | null>;
  update(number: string, patch: (o: Order) => void): Promise<Order | null>;
  /** Records a webhook event id; false if already processed (UNIQUE). */
  markEvent(eventId: string): Promise<boolean>;
}

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function orderNumber(): string {
  const bytes = randomBytes(8);
  return `AH${Array.from(bytes, (b) => ALPHABET[b % 32]).join("")}`;
}

export function createMemoryOrderStore(): OrderStore {
  const orders = new Map<string, Order>();
  const idem = new Map<string, string>();
  const payments = new Map<string, string>();
  const events = new Set<string>();
  const docSeq = new Map<string, number>();
  const clone = (o: Order): Order => structuredClone(o);

  return {
    async create(input) {
      const key = `${input.customerId}:${input.idempotencyKey}`;
      if (idem.has(key)) throw new Error("Duplicate idempotency key");
      let number = orderNumber();
      while (orders.has(number)) number = orderNumber();
      const order: Order = { ...structuredClone(input), id: `ord_${randomBytes(12).toString("hex")}`, number };
      orders.set(number, order);
      idem.set(key, number);
      for (const a of order.attempts) payments.set(a.paymentId, number);
      return clone(order);
    },
    async get(number) {
      const o = orders.get(number);
      return o ? clone(o) : null;
    },
    async byIdempotency(customerId, key) {
      const n = idem.get(`${customerId}:${key}`);
      return n ? clone(orders.get(n)!) : null;
    },
    async byPaymentId(paymentId) {
      const n = payments.get(paymentId);
      return n ? clone(orders.get(n)!) : null;
    },
    async listByStatus(status) {
      return [...orders.values()].filter((o) => o.status === status).map(clone);
    },
    async listByCustomer(customerId) {
      return [...orders.values()]
        .filter((o) => o.customerId === customerId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(clone);
    },
    async listPickups(storeCode) {
      return [...orders.values()]
        .filter((o) => pickupStoreOf(o) === storeCode)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(clone);
    },
    async listRecent(limit) {
      return [...orders.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map(clone);
    },
    async nextDocumentNumber(prefix, fy) {
      const key = seriesCounter(prefix, fy);
      const n = (docSeq.get(key) ?? 0) + 1;
      docSeq.set(key, n);
      return formatDocumentNumber(prefix, fy, n);
    },
    async transition(number, from, to, patch) {
      const o = orders.get(number);
      if (!o || !from.includes(o.status)) return null;
      o.status = to;
      patch?.(o);
      for (const a of o.attempts) payments.set(a.paymentId, number);
      return clone(o);
    },
    async update(number, patch) {
      const o = orders.get(number);
      if (!o) return null;
      patch(o);
      for (const a of o.attempts) {
        const owner = payments.get(a.paymentId);
        if (owner && owner !== number) throw new Error("Payment id already belongs to another order");
        payments.set(a.paymentId, number);
      }
      return clone(o);
    },
    async markEvent(eventId) {
      if (events.has(eventId)) return false;
      events.add(eventId);
      return true;
    },
  };
}

export function resolveOrders(env: Env = process.env): OrderStore {
  const db = dbStores(env);
  if (db) return db.orders;
  if (mockDataAllowed(env)) return devSingleton("order_store", createMemoryOrderStore);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("Orders");
  };
  return {
    create: fail,
    get: fail,
    byIdempotency: fail,
    byPaymentId: fail,
    listByStatus: fail,
    listByCustomer: fail,
    listPickups: fail,
    listRecent: fail,
    nextDocumentNumber: fail,
    transition: fail,
    update: fail,
    markEvent: fail,
  };
}

/** M7c: what the customer sees about a click & collect order (the store and the pickup dates). */
export function collectView(o: Pick<Order, "collect">) {
  return o.collect ? { store: o.collect.storeName, readyAt: o.collect.readyAt, collectBy: o.collect.collectBy, collectedAt: o.collect.collectedAt } : null;
}

/** What the customer's browser may see (confirmation page). */
export function publicOrder(o: Order) {
  const lastAttempt = o.attempts.at(-1);
  return {
    number: o.number,
    status: o.status,
    paymentMethod: o.paymentMethod,
    paymentStatus: o.paymentMethod === "cod" ? "cod" : (lastAttempt?.status ?? "pending"),
    canRetryPayment: o.paymentMethod !== "cod" && (o.status === "payment_failed" || o.status === "expired"),
    lines: o.lines.map((l) => ({ productId: l.productId, title: l.title, colour: l.colour, size: l.size, quantity: l.quantity, image: l.image, net: l.net, handle: l.handle })),
    totals: {
      mrpTotal: o.pricing.mrpTotal,
      savings: o.pricing.savings,
      shipping: o.pricing.shipping,
      codFee: o.pricing.codFee,
      expressFee: o.pricing.expressFee,
      total: o.pricing.total,
      gst: o.pricing.gst.total,
    },
    // CHK-05 wallet tenders (payment instruments — the invoice total stays the full order total).
    tenders: o.tenders ? { coins: o.tenders.coins, giftCardLast4: o.tenders.giftCard?.last4 ?? null, giftCard: o.tenders.giftCard?.amount ?? 0, storeCredit: o.tenders.storeCredit, total: o.tenders.total } : null,
    payable: orderPayable(o),
    delivery: o.delivery,
    collect: collectView(o),
    address: { name: o.address.name, city: o.address.city, pincode: o.address.pincode },
    createdAt: o.createdAt,
  };
}
