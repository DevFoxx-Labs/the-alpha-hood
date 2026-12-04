import { describe, expect, it } from "vitest";
import { parseAddress } from "@/lib/checkout/address";
import { handlePaymentEvent, placeOrder, quote, type CheckoutDeps } from "@/lib/checkout/service";
import { createMockAdapter } from "@/lib/commerce/mock";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { createKeyedLock } from "@/lib/concurrency/lock";
import { createMemoryCustomerStore } from "@/lib/customers/store";
import { createLocation, createMemoryLocationStore, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { advanceFulfilment } from "@/lib/orders/lifecycle";
import { createMemoryOrderStore } from "@/lib/orders/store";
import { createDemoGateway } from "@/lib/payments/gateway";
import { demoVerify } from "@/lib/payments/test-helpers";
import { createMemoryPhotoStore } from "@/lib/returns/photos";
import { createMemoryReturnStore, createReturn, parseReturnInput, pickupDates, type ReturnDeps } from "@/lib/returns/service";
import { createMockShipping } from "@/lib/shipping";
import { createMemoryStockLedger } from "@/lib/stock/ledger";
import { createMemoryCreditLedger } from "@/lib/wallet/store-credit";
import type { PosContext } from "./auth";
import { codRefundOptions, findOnlineOrder, returnOnlineOrder, type BorisDeps } from "./boris";
import { attachToken } from "./customers";
import { createMemoryShiftStore } from "./shift-store";

/** POS-RET-05 (BORIS): online orders returned at a store counter, through the one online return service. */
const T0 = new Date("2026-11-23T05:00:00Z");
const ENV = { CHECKOUT_ENABLED: "true", COD_ENABLED: "true", NODE_ENV: "test" };
const ADDRESS = { name: "Test Buyer", phone: "9876543210", pincode: "411045", line1: "Flat 12, Shanti Apartments, Baner Road", line2: "Baner", landmark: "Near park", city: "Pune", state: "Maharashtra", type: "home" };
const shirt = MOCK_PRODUCTS.find((p) => p.category === "shirts" && p.sizes.filter((s) => s.stock >= 5).length >= 2)!;
const size = shirt.sizes.filter((s) => s.stock >= 5)[0].label;
const STORE = "QBR-01";

async function setup(env: Record<string, string> = {}) {
  const gateway = createDemoGateway("test-secret-test-secret-test-secret!!");
  const base: CheckoutDeps = { commerce: createMockAdapter(), customers: createMemoryCustomerStore(), orders: createMemoryOrderStore(), gateway, shipping: createMockShipping(), locks: createKeyedLock(), env: ENV };
  const byId = new Map(MOCK_PRODUCTS.map((p) => [p.id, p]));
  const online: ReturnDeps = { ...base, returns: createMemoryReturnStore(), credit: createMemoryCreditLedger(), photos: createMemoryPhotoStore(), categoryOf: (id) => byId.get(id)?.category, sizesOf: () => [] };
  const locations = createMemoryLocationStore();
  await ensureDefaultWarehouse(locations);
  await createLocation(locations, { code: STORE, draft: { ...emptyDraft("store"), name: "BORIS store", status: "active", address: { line1: "Shop 1, Return Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
  const shifts = createMemoryShiftStore();
  const stock = createMemoryStockLedger();
  const device = { id: "dev_boris000000000000000000", storeCode: STORE } as PosContext["device"];
  const ctx = { device, staff: { id: "stf_boris", name: "Counter Kiran", assignments: [{ storeCode: STORE, role: "pos_cashier" }] }, storeCode: STORE } as unknown as PosContext;
  await shifts.create({ id: "shf_boris00000000000000", storeCode: STORE, deviceId: device.id, status: "open", businessDate: new Date(T0.getTime() + 330 * 60_000).toISOString().slice(0, 10), openedBy: "stf_boris", openedAt: T0.toISOString(), float: { notes: {}, coins: 0 }, floatTotal: 0, floatDifference: null, movements: [], cashSales: 0, cashRefunds: 0, sales: 0, close: null, version: 1 });
  const deps: BorisDeps = { online: async () => online, customers: base.customers, stock, locations, shifts, env };
  return { deps, online, ctx, gateway, stock, shifts };
}

async function delivered(s: Awaited<ReturnType<typeof setup>>, payment: "upi" | "cod", phone: string) {
  const d = s.online;
  const { customer } = await d.customers.findOrCreateByPhone(phone);
  const address = await d.customers.addAddress(customer.id, parseAddress(ADDRESS));
  const cart = await d.commerce.cart.create();
  await d.commerce.cart.addLine(cart.id, { productId: shirt.id, size, quantity: 2 });
  const q = await quote(d, { customerId: customer.id, cartId: cart.id, addressId: address.id, speed: "standard", payment, now: T0 });
  const placed = await placeOrder(d, { customerId: customer.id, cartId: cart.id, addressId: address.id, speed: "standard", payment, idempotencyKey: crypto.randomUUID(), expectedTotal: q.pricing.total, now: T0 });
  if (payment !== "cod") {
    const signed = s.gateway.simulate(placed.redirectUrl.split("/").pop()!, "succeeded", T0.getTime())!;
    await handlePaymentEvent(d, demoVerify(s.gateway, signed.rawBody, signed.signature, signed.timestamp, T0.getTime())!, T0);
  }
  for (const to of ["packed", "shipped", "delivered"] as const) await advanceFulfilment(d, placed.orderNumber, to, T0);
  return { customer, address, order: (await d.orders.get(placed.orderNumber))!, attach: attachToken(customer.id, s.ctx.device.id, T0) };
}

const key = () => `boris-key-${crypto.randomUUID()}`;

describe("POS-RET-05 online orders returned at a store", () => {
  it("COD → store credit by default; UPI / cash only when the admin allows it", () => {
    expect(codRefundOptions({})).toEqual(["store_credit"]);
    expect(codRefundOptions({ POS_COD_RETURN_REFUND: "nonsense" })).toEqual(["store_credit"]);
    expect(codRefundOptions({ POS_COD_RETURN_REFUND: "store_credit_cash" })).toEqual(["store_credit", "store_cash"]);
    expect(codRefundOptions({ POS_COD_RETURN_REFUND: "all" })).toEqual(["store_credit", "upi", "store_cash"]);
  });

  it("COD order: only the customer's own order; store credit; fine piece into THIS store's stock; same key once", async () => {
    const s = await setup();
    const { order, attach } = await delivered(s, "cod", "+919811100001");
    const other = await delivered(s, "cod", "+919811100002");
    await expect(findOnlineOrder(s.deps, s.ctx, { orderNumber: other.order.number, customer: attach }, T0)).rejects.toMatchObject({ status: 404 });
    await expect(findOnlineOrder(s.deps, s.ctx, { orderNumber: order.number, customer: "nope" }, T0)).rejects.toMatchObject({ code: "invalid_input" });
    const found = await findOnlineOrder(s.deps, s.ctx, { orderNumber: order.number.toLowerCase(), customer: attach }, T0);
    expect(found.refundOptions).toEqual(["store_credit"]);
    const items = [{ lineId: order.lines[0].lineId, quantity: 1, condition: "sellable" }];
    await expect(returnOnlineOrder(s.deps, s.ctx, { key: key(), orderNumber: order.number, customer: attach, items, reason: "too_small", refundTo: "store_cash" }, T0)).rejects.toMatchObject({ code: "invalid_input" });
    const k = key();
    const r = await returnOnlineOrder(s.deps, s.ctx, { key: k, orderNumber: order.number, customer: attach, items, reason: "too_small", refundTo: "store_credit" }, T0);
    expect(r.ret).toMatchObject({ status: "completed", refundTo: "store_credit" });
    expect(await s.online.credit.balance(order.customerId)).toBe(r.ret.amounts.payable + r.ret.amounts.bonus);
    expect((await s.stock.levels({ locationCodes: [STORE] })).find((l) => l.productId === shirt.id && l.size === size)?.onHand).toBe(1);
    const again = await returnOnlineOrder(s.deps, s.ctx, { key: k, orderNumber: order.number, customer: attach, items, reason: "too_small", refundTo: "store_credit" }, T0);
    expect(again).toMatchObject({ replay: true, ret: { number: r.ret.number } });
    expect(await s.online.credit.balance(order.customerId)).toBe(r.ret.amounts.payable + r.ret.amounts.bonus);
    // One return service for both channels: the second piece can still come back, a third can't.
    const last = await returnOnlineOrder(s.deps, s.ctx, { key: key(), orderNumber: order.number, customer: attach, items: [{ ...items[0], condition: "damaged" }], reason: "damaged", refundTo: "store_credit" }, T0);
    expect(last.ret.status).toBe("completed");
    expect((await s.stock.levels({ locationCodes: [STORE] })).find((l) => l.productId === shirt.id && l.size === size)?.onHand).toBe(1); // damaged: not into stock
    await expect(returnOnlineOrder(s.deps, s.ctx, { key: key(), orderNumber: order.number, customer: attach, items, reason: "too_small", refundTo: "store_credit" }, T0)).rejects.toBeTruthy();
    expect((await s.online.orders.get(order.number))!.fulfilment).toBe("returned");
  });

  it("a piece returned online can't come back at the store too", async () => {
    const s = await setup();
    const { order, attach, address } = await delivered(s, "cod", "+919811100003");
    const body = { items: [{ lineId: order.lines[0].lineId, quantity: 2 }], reason: "too_small", resolution: "store_credit", addressId: address.id, date: pickupDates(T0)[0], slot: "morning" };
    await createReturn(s.online, order.customerId, parseReturnInput(body, order.number), T0);
    await expect(returnOnlineOrder(s.deps, s.ctx, { key: key(), orderNumber: order.number, customer: attach, items: [{ lineId: order.lines[0].lineId, quantity: 1, condition: "sellable" }], reason: "too_small", refundTo: "store_credit" }, T0)).rejects.toBeTruthy();
  });

  it("cash from the drawer when allowed: the order records a store-cash refund and the shift's cash refunds go up", async () => {
    const s = await setup({ POS_COD_RETURN_REFUND: "store_credit_cash" });
    const { order, attach } = await delivered(s, "cod", "+919811100004");
    const r = await returnOnlineOrder(s.deps, s.ctx, { key: key(), orderNumber: order.number, customer: attach, items: [{ lineId: order.lines[0].lineId, quantity: 1, condition: "sellable" }], reason: "too_small", refundTo: "store_cash" }, T0);
    const o = (await s.online.orders.get(order.number))!;
    const cash = o.refunds.find((x) => x.to === "store_cash")!;
    expect(cash).toMatchObject({ status: "completed", amount: r.ret.amounts.payable });
    expect((await s.shifts.get("shf_boris00000000000000"))!.cashRefunds).toBe(cash.amount);
  });

  it("prepaid order: back to the original payment (gateway) or store credit; never cash", async () => {
    const s = await setup({ POS_COD_RETURN_REFUND: "all" });
    const { order, attach } = await delivered(s, "upi", "+919811100005");
    const found = await findOnlineOrder(s.deps, s.ctx, { orderNumber: order.number, customer: attach }, T0);
    expect(found.refundOptions).toEqual(["source", "store_credit"]);
    await expect(returnOnlineOrder(s.deps, s.ctx, { key: key(), orderNumber: order.number, customer: attach, items: [{ lineId: order.lines[0].lineId, quantity: 1, condition: "sellable" }], reason: "too_small", refundTo: "store_cash" }, T0)).rejects.toMatchObject({ code: "invalid_input" });
    const r = await returnOnlineOrder(s.deps, s.ctx, { key: key(), orderNumber: order.number, customer: attach, items: [{ lineId: order.lines[0].lineId, quantity: 1, condition: "sellable" }], reason: "too_small", refundTo: "source" }, T0);
    expect(r.ret.status).toBe("completed");
    expect((await s.online.orders.get(order.number))!.refunds.some((x) => x.to === "source")).toBe(true);
  });
});
