import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import type { SmsAdapter } from "@/lib/notify/sms";
import { advanceFulfilment, cancelOrder } from "@/lib/orders/lifecycle";
import { createDemoGateway } from "@/lib/payments/gateway";
import { demoVerify } from "@/lib/payments/test-helpers";
import { createDevice, createPosStaff, enrolDevice, type PosAuthDeps, posContext, setPin, signIn } from "@/lib/pos/auth";
import { completeHandover, type CollectDeps, expireUncollected, findPickup, markReady, pickupQueue, startHandover } from "@/lib/pos/collect";
import { createMockShipping } from "@/lib/shipping";
import { type CheckoutDeps, handlePaymentEvent, placeOrder, quote } from "@/lib/checkout/service";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M7c click & collect (POS-SALE-10): checkout → store shelf → ready → OTP handover / expiry — memory + every configured database. */
const A = "QCC-01";
const B = "QCC-02";
const NO_CC = "QCC-03";
const ENV = { CHECKOUT_ENABLED: "true", COD_ENABLED: "true", CLICK_COLLECT_ENABLED: "true", CLICK_COLLECT_PICKUP_DAYS: "7", NODE_ENV: "test" };
const product = MOCK_PRODUCTS.find((p) => p.price >= 100_000 && p.price <= p.mrp && p.sizes.length >= 2)!;
const SIZE = product.sizes[0].label;
const OTHER = product.sizes[1].label;
const T0 = new Date("2026-12-10T05:00:00Z");

for (const target of testTargets()) {
  describe(`click & collect contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    let lastCode = "";
    const sms = { name: "test", sendOtp: async (_p: string, code: string) => ((lastCode = code), {}), supports: () => false, send: async () => ({ providerId: "x" }) } as SmsAdapter;
    const gateway = createDemoGateway("test-secret-test-secret-test-secret!!");
    const deps = (env: Record<string, string> = ENV): CheckoutDeps => ({ commerce: s.commerce, customers: s.customers, orders: s.orders, gateway, shipping: createMockShipping(), locks: s.locks, env, loyalty: s.loyalty, wallet: { loyalty: s.loyalty, credit: s.credit, giftCards: s.giftCards }, locations: s.locations, storeStock: s.stock });
    const cdeps = (): CollectDeps => ({ checkout: deps(), otp: s.otp, sms });
    const pos = (): PosAuthDeps => ({ store: s.pos, locations: s.locations });
    const store = (name: string, cc: boolean) => ({ ...emptyDraft("store"), name, status: "active", address: { line1: "Shop 1, Collect Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" }, capabilities: { ...emptyDraft("store").capabilities, sellsInStore: true, clickAndCollect: cc }, safetyStock: 0 });
    const shelf = async (code: string, size = SIZE) => (await s.stock.levels({ locationCodes: [code], productIds: [product.id] })).find((l) => l.size === size)?.onHand ?? 0;

    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: A, draft: store("Collect store", true) });
      await createLocation(s.locations, { code: B, draft: store("Second collect store", true) });
      await createLocation(s.locations, { code: NO_CC, draft: store("No pickup store", false) });
      await s.stock.apply("cc-receive-a", [{ locationCode: A, productId: product.id, size: SIZE, delta: 3, reason: "receive" }], { actor: null, note: "seed" });
      await s.stock.apply("cc-receive-b", [{ locationCode: B, productId: product.id, size: SIZE, delta: 1, reason: "receive" }], { actor: null, note: "seed" });
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    const phone = () => `+9196${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
    async function buyer(size = SIZE, qty = 1) {
      const { customer } = await s.customers.findOrCreateByPhone(phone());
      await s.customers.setName(customer.id, "Neha Sharma");
      const cart = await s.commerce.cart.create();
      await s.commerce.cart.addLine(cart.id, { productId: product.id, size, quantity: qty });
      return { customerId: customer.id, cartId: cart.id };
    }
    async function place(b: { customerId: string; cartId: string }, collectAt: string, payment: "upi" | "cod" = "upi", d = deps()) {
      const q = await quote(d, { customerId: b.customerId, cartId: b.cartId, addressId: null, speed: "standard", payment, collectAt, now: T0 });
      return placeOrder(d, { customerId: b.customerId, cartId: b.cartId, addressId: null, collectAt, speed: "standard", payment, idempotencyKey: crypto.randomUUID(), expectedTotal: q.payable, now: T0 });
    }
    async function pay(redirectUrl: string, outcome: "succeeded" | "failed") {
      const paymentId = redirectUrl.split("/").pop()!;
      const signed = gateway.simulate(paymentId, outcome, T0.getTime())!;
      return handlePaymentEvent(deps(), demoVerify(gateway, signed.rawBody, signed.signature, signed.timestamp, T0.getTime())!, T0);
    }
    async function till(code: string) {
      const { pairingCode } = await createDevice(pos(), { storeCode: code, name: `Till ${Math.random().toString(36).slice(2, 6)}` });
      const { device, credential } = await enrolDevice(pos(), { code: pairingCode });
      const { staff, setupCode } = await createPosStaff(pos(), { name: `Cashier ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode: code, role: "pos_cashier" }] });
      await setPin(pos(), device, { staffId: staff.id, setupCode, pin: "482910" });
      const { token } = await signIn(pos(), device, { staffId: staff.id, pin: "482910" });
      return posContext(pos(), credential, token, "pos.tender");
    }

    it("quote: pickup stores with 'all here?', no shipping fee, no COD, GST of the store's state; refused when off / not a pickup store", async () => {
      const b = await buyer();
      const q = await quote(deps(), { customerId: b.customerId, cartId: b.cartId, addressId: null, speed: "standard", payment: "upi", collectAt: A, now: T0 });
      expect(q.pickup.map((p) => p.code)).toEqual(expect.arrayContaining([A, B]));
      expect(q.pickup.find((p) => p.code === NO_CC)).toBeUndefined();
      expect(q.collect).toMatchObject({ code: A, available: true });
      expect(q.pricing.shipping).toBe(0);
      expect(q.pricing.gst.igst).toBe(0);
      expect(q.cod?.allowed).toBe(false);
      await expect(quote(deps(), { customerId: b.customerId, cartId: b.cartId, addressId: null, speed: "standard", payment: "upi", collectAt: NO_CC, now: T0 })).rejects.toMatchObject({ code: "collect_unavailable" });
      await expect(quote(deps({ ...ENV, CLICK_COLLECT_ENABLED: "false" }), { customerId: b.customerId, cartId: b.cartId, addressId: null, speed: "standard", payment: "upi", collectAt: A, now: T0 })).rejects.toMatchObject({ code: "collect_unavailable" });
      expect((await quote(deps({ ...ENV, CLICK_COLLECT_ENABLED: "false" }), { customerId: b.customerId, cartId: b.cartId, addressId: null, speed: "standard", payment: "upi", now: T0 })).pickup).toEqual([]);
      // A size that isn't on any shelf: listed but not available, and placing is refused.
      const c = await buyer(OTHER);
      const qc = await quote(deps(), { customerId: c.customerId, cartId: c.cartId, addressId: null, speed: "standard", payment: "upi", collectAt: A, now: T0 });
      expect(qc.collect?.available).toBe(false);
      await expect(place(c, A)).rejects.toMatchObject({ code: "out_of_stock" });
      // COD is never allowed for click & collect.
      await expect(place(await buyer(), A, "cod")).rejects.toMatchObject({ code: "cod_unavailable" });
    });

    it("placing takes the store's shelf (not the warehouse); a failed payment puts it back; the last unit sells once", async () => {
      const wh = await s.commerce.inventory.available(product.id, SIZE, T0);
      const before = await shelf(A);
      const failed = await place(await buyer(), A);
      expect(failed.status).toBe("pending_payment");
      expect(await shelf(A)).toBe(before - 1);
      expect(await pay(failed.redirectUrl, "failed")).toBe("failed");
      expect(await shelf(A)).toBe(before);
      expect(await s.commerce.inventory.available(product.id, SIZE, T0)).toBe(wh);
      // Store B has exactly one unit: two shoppers at once → one order.
      const [x, y] = [await buyer(), await buyer()];
      const race = await Promise.allSettled([place(x, B), place(y, B)]);
      expect(race.filter((r) => r.status === "fulfilled"), JSON.stringify(race.map((r) => (r.status === "rejected" ? String(r.reason?.code ?? r.reason) : "ok")))).toHaveLength(1);
      expect(await shelf(B)).toBe(0);
    });

    it("POS: queue at THIS store only → ready (customer told) → code to the order's phone → collected once, with an invoice", async () => {
      const b = await buyer();
      const placed = await place(b, A);
      expect(await pay(placed.redirectUrl, "succeeded")).toBe("confirmed");
      const order = (await s.orders.get(placed.orderNumber))!;
      expect(order).toMatchObject({ fulfilledFrom: A, collect: { storeCode: A, stockHeld: true }, fulfilment: "confirmed" });
      expect(order.address.line1).toContain("Collect at");
      // Never shipped by the warehouse flow.
      await expect(advanceFulfilment(deps(), order.number, "packed", T0)).rejects.toMatchObject({ code: "invalid_transition" });

      const a = await till(A);
      const other = await till(B);
      const queue = await pickupQueue(cdeps(), a, T0);
      const row = queue.find((q) => q.number === order.number)!;
      expect(row).toMatchObject({ state: "to_pick", customer: { firstName: "Neha" } });
      expect(row.customer.maskedPhone).toMatch(/^\d{2}X{6}\d{2}$/);
      expect(JSON.stringify(queue)).not.toContain(b.customerId);
      expect((await pickupQueue(cdeps(), other, T0)).some((q) => q.number === order.number)).toBe(false);
      await expect(findPickup(cdeps(), other, order.number)).rejects.toMatchObject({ status: 404 });
      await expect(markReady(cdeps(), other, order.number)).rejects.toMatchObject({ status: 404 });
      await expect(startHandover(cdeps(), a, order.number)).rejects.toMatchObject({ code: "conflict" }); // not ready yet

      const ready = await markReady(cdeps(), a, order.number, T0);
      expect(ready.state).toBe("ready");
      expect(Date.parse(ready.collectBy!) - T0.getTime()).toBe(7 * 86_400_000);
      await expect(markReady(cdeps(), a, order.number, T0)).rejects.toMatchObject({ code: "conflict" });
      // A customer can't cancel a ready order themselves.
      await expect(cancelOrder(deps(), b.customerId, order.number, T0)).rejects.toMatchObject({ code: "not_cancellable" });

      const sent = await startHandover(cdeps(), a, order.number, T0.getTime());
      const code = lastCode;
      await expect(completeHandover(cdeps(), a, { number: order.number, challengeId: sent.challengeId, code: code === "000000" ? "111111" : "000000" }, T0)).rejects.toMatchObject({ code: "invalid_code" });
      // The code is bound to this order: it doesn't verify for another order.
      const second = await place(await buyer(), A);
      await pay(second.redirectUrl, "succeeded");
      await markReady(cdeps(), a, second.orderNumber, T0);
      await expect(completeHandover(cdeps(), a, { number: second.orderNumber, challengeId: sent.challengeId, code }, T0)).rejects.toMatchObject({ code: "invalid_code" });
      const fresh = await startHandover(cdeps(), a, order.number, T0.getTime() + 40_000);
      const done = await completeHandover(cdeps(), a, { number: order.number, challengeId: fresh.challengeId, code: lastCode }, new Date(T0.getTime() + 41_000));
      expect(done.invoice).toMatch(/^INV\//);
      const after = (await s.orders.get(order.number))!;
      expect(after).toMatchObject({ fulfilment: "delivered", collect: { handedOverBy: a.staff.id } });
      expect(after.deliveredAt).toBeTruthy();
      expect((await pickupQueue(cdeps(), a, T0)).some((q) => q.number === order.number)).toBe(false);
      const again = await startHandover(cdeps(), a, order.number, T0.getTime() + 90_000).catch((e) => e);
      expect(again).toMatchObject({ code: "conflict" });
    });

    it("not collected in time → cancelled by the system, refunded in full, back on the shelf (once)", async () => {
      const a = await till(A);
      await s.stock.apply("cc-receive-a-2", [{ locationCode: A, productId: product.id, size: SIZE, delta: 2, reason: "receive" }], { actor: null, note: "seed" });
      const placed = await place(await buyer(), A);
      await pay(placed.redirectUrl, "succeeded");
      await markReady(cdeps(), a, placed.orderNumber, T0);
      // The earlier test left one more ready order at A (the "second" order) — it expires too.
      const readyAtA = (await pickupQueue(cdeps(), a, T0)).filter((q) => q.state === "ready").length;
      const before = await shelf(A);
      expect(await expireUncollected({ ...cdeps(), locations: s.locations }, new Date(T0.getTime() + 6 * 86_400_000))).toBe(0);
      const later = new Date(T0.getTime() + 8 * 86_400_000);
      const [n1, n2] = await Promise.all([expireUncollected({ ...cdeps(), locations: s.locations }, later), expireUncollected({ ...cdeps(), locations: s.locations }, later)]);
      expect(n1 + n2).toBe(readyAtA);
      const o = (await s.orders.get(placed.orderNumber))!;
      expect(o.fulfilment).toBe("cancelled");
      expect(o.refunds.filter((r) => r.to === "source")).toHaveLength(1);
      expect(o.refunds[0].amount).toBe(o.payable ?? o.pricing.total);
      expect(await shelf(A)).toBe(before + readyAtA);
      expect((await pickupQueue(cdeps(), a, later)).filter((q) => q.state === "ready")).toHaveLength(0);
      expect(o.collect?.stockHeld).toBe(false);
    });
  });
}
