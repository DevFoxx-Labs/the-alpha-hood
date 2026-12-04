import type { Env } from "@/lib/mock-guard";
import type { Order } from "@/lib/orders/store";
import { createCounterReturn, publicReturn, ReturnError, type ReturnDeps as OnlineReturnDeps } from "@/lib/returns/service";
import { RETURN_REASONS, returnEligibility, type ReturnReason } from "@/lib/returns/rules";
import type { StockLedger } from "@/lib/stock/ledger";
import type { LocationStore } from "@/lib/locations/store";
import type { CustomerStore } from "@/lib/customers/store";
import { PosAuthError, type PosContext } from "./auth";
import { attachedCustomer } from "./customers";
import { type ReturnCondition } from "./return-types";
import type { ShiftStore } from "./shift-store";
import { shiftIsStale } from "./shift-types";

/**
 * POS-RET-05 (BORIS): an ONLINE order returned at a store counter. Thin adapter over the one online return service
 * (`lib/returns/service.ts`), so a piece can never be returned twice (online and in store) and the order's refunds,
 * timeline, loyalty and notifications stay as for any return.
 *
 * - The customer proves their number at the counter (attach code, M2a); only THEIR delivered orders are found.
 * - The piece is checked at the counter: fine → into THIS store's stock; damaged → not into stock.
 * - Money: prepaid → the original payment (gateway) or store credit; **cash on delivery → store credit**, unless the
 *   admin allows UPI payout and / or cash from the drawer (Settings → Warehouse checks, `POS_COD_RETURN_REFUND`).
 * - The same key repeats safely (the return is found again, nothing twice).
 */
export interface BorisDeps {
  online: (productIds: string[]) => Promise<OnlineReturnDeps>;
  customers: CustomerStore;
  stock: StockLedger;
  locations: LocationStore;
  shifts: ShiftStore;
  env?: Env;
}

export type CodRefund = "store_credit" | "upi" | "store_cash";

/** What a cash-on-delivery order may be refunded as at a store. Unset / unknown = store credit only (fail closed). */
export function codRefundOptions(env: Env = process.env): CodRefund[] {
  switch (env.POS_COD_RETURN_REFUND) {
    case "store_credit_upi":
      return ["store_credit", "upi"];
    case "store_credit_cash":
      return ["store_credit", "store_cash"];
    case "all":
      return ["store_credit", "upi", "store_cash"];
    default:
      return ["store_credit"];
  }
}

const ORDER_RE = /^AH[0-9A-Z]{8}$/;
const KEY_RE = /^[A-Za-z0-9-]{16,64}$/;

async function customerOrder(deps: BorisDeps, ctx: PosContext, input: { orderNumber: unknown; customer: unknown }, now: Date) {
  const customer = await attachedCustomer(deps, ctx.device.id, input.customer, now);
  if (!customer) throw new PosAuthError("invalid_input", "Add the customer first (their code).", 422);
  const number = typeof input.orderNumber === "string" ? input.orderNumber.trim().toUpperCase() : "";
  if (!ORDER_RE.test(number)) throw new PosAuthError("invalid_input", "Order number, e.g. AH1A2B3C4D.", 422);
  const online = await deps.online([]);
  const order = await online.orders.get(number);
  if (!order || order.customerId !== customer.id) throw new PosAuthError("invalid_input", "That order isn't this customer's.", 404);
  return { customer, order };
}

function refundOptions(order: Order, env: Env) {
  return order.paymentMethod === "cod" ? codRefundOptions(env) : (["source", "store_credit"] as const).slice();
}

/** The customer's online order with what can still come back and how the money can be refunded here. */
export async function findOnlineOrder(deps: BorisDeps, ctx: PosContext, input: { orderNumber: unknown; customer: unknown }, now = new Date()) {
  const { order } = await customerOrder(deps, ctx, input, now);
  const online = await deps.online(order.lines.map((l) => l.productId));
  const e = returnEligibility(order, online.categoryOf, now);
  return {
    order: { number: order.number, createdAt: order.createdAt, paymentMethod: order.paymentMethod, lines: order.lines.map((l) => ({ lineId: l.lineId, title: l.title, size: l.size, quantity: l.quantity, paid: l.net })) },
    eligibility: e,
    refundOptions: refundOptions(order, deps.env ?? process.env),
  };
}

/** Makes the return through the online return service, at this store, and settles it at once. */
export async function returnOnlineOrder(
  deps: BorisDeps,
  ctx: PosContext,
  input: { key: unknown; orderNumber: unknown; customer: unknown; items: unknown; reason: unknown; refundTo: unknown; upiId?: unknown },
  now = new Date(),
) {
  if (typeof input.key !== "string" || !KEY_RE.test(input.key)) throw new PosAuthError("invalid_input", "Missing return key. Reload the register.", 422);
  const { customer, order } = await customerOrder(deps, ctx, input, now);
  const shift = await deps.shifts.openFor(ctx.device.id);
  if (!shift) throw new PosAuthError("conflict", "Open a shift first.", 409);
  if (shiftIsStale(shift, now)) throw new PosAuthError("conflict", `This shift is from ${shift.businessDate}. Close it and open a new one.`, 409);
  const reason = typeof input.reason === "string" && input.reason in RETURN_REASONS ? (input.reason as ReturnReason) : null;
  if (!reason) throw new PosAuthError("invalid_input", "Choose why it's coming back.", 422);
  const allowed = refundOptions(order, deps.env ?? process.env) as string[];
  if (typeof input.refundTo !== "string" || !allowed.includes(input.refundTo)) {
    throw new PosAuthError("invalid_input", order.paymentMethod === "cod" ? "Cash-on-delivery orders are refunded as store credit here." : "Prepaid orders go back to the original payment or to store credit.", 422);
  }
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 20) throw new PosAuthError("invalid_input", "Choose what comes back.", 422);
  const items = input.items.map((r) => {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    if (typeof o.lineId !== "string" || !/^line_[a-f0-9]{32}$/.test(o.lineId)) throw new PosAuthError("invalid_input", "Unknown item.", 422);
    if (typeof o.quantity !== "number" || !Number.isInteger(o.quantity) || o.quantity < 1 || o.quantity > 5) throw new PosAuthError("invalid_input", "Quantity: 1–5.", 422);
    if (o.condition !== "sellable" && o.condition !== "damaged") throw new PosAuthError("invalid_input", "Is the item fine or damaged?", 422);
    return { lineId: o.lineId, quantity: o.quantity, condition: o.condition as ReturnCondition };
  });
  const online = await deps.online(order.lines.map((l) => l.productId));
  // Idempotent per key: a retry finds the return this key already made (checked again under the order lock).
  const marker = `pos-key:${input.key}`;
  const prior = (await online.returns.listByOrder(order.number)).find((r) => r.comment.includes(marker));
  if (prior) return { ret: publicReturn(prior), replay: true };
  const location = await deps.locations.getByCode(ctx.storeCode);
  if (!location) throw new PosAuthError("not_ready", "Store not found.", 409);
  const upiId = input.refundTo === "upi" && typeof input.upiId === "string" ? input.upiId.trim() : null;
  try {
    const ret = await createCounterReturn(
      online,
      customer.id,
      { orderNumber: order.number, items: items.map(({ lineId, quantity }) => ({ lineId, quantity })), reason, refundTo: input.refundTo as "source" | "store_credit" | "upi" | "store_cash", upiId, store: { code: ctx.storeCode, city: location.address.city, pincode: location.address.pincode }, staff: ctx.staff.name, dedupe: marker },
      {
        // Fine pieces go into THIS store's stock (never the online warehouse); damaged ones don't.
        restock: async (returned) => {
          const moves = returned
            .map((x, i) => ({ x, condition: items[i]?.condition }))
            .filter((m) => m.condition === "sellable")
            .map(({ x }) => ({ locationCode: ctx.storeCode, productId: x.productId, size: x.size, delta: x.quantity, reason: "return" as const }));
          if (moves.length) await deps.stock.apply(`pos-boris-${input.key}`, moves, { actor: ctx.staff.id, note: `Online order ${order.number} returned at the counter` }, now);
        },
        // Cash from the drawer (only when the admin allows it): the shift's expected cash goes down.
        cashPaid: async (amount) => {
          for (let i = 0; i < 10; i++) {
            const cur = await deps.shifts.get(shift.id);
            if (!cur || cur.status !== "open") break;
            if (await deps.shifts.update(cur.id, cur, { ...cur, cashRefunds: cur.cashRefunds + amount, version: cur.version + 1 })) break;
          }
        },
      },
      now,
    );
    return { ret: publicReturn(ret), replay: false };
  } catch (e) {
    if (e instanceof ReturnError) throw new PosAuthError(e.status === 404 ? "invalid_input" : e.status === 409 ? "conflict" : "invalid_input", e.message, e.status);
    throw e;
  }
}
