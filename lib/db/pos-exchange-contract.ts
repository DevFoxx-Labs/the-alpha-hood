import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { readLegalConfig } from "@/lib/legal/config";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { attachToken } from "@/lib/pos/customers";
import { exchangeOwner } from "@/lib/pos/return-types";
import { billsForCustomer, createReturn, exchange, type ReturnDeps } from "@/lib/pos/returns";
import { completeSale, quoteBag, voidSale } from "@/lib/pos/sale";
import { openShift } from "@/lib/pos/shifts";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M3b: exchange at the counter (POS-RET-02) and returns without the paper bill (POS-RET-07) — memory + databases. */
const STORE = "QXC-01";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const ok = (p: (typeof MOCK_PRODUCTS)[number]) => p.sizes.length >= 2 && p.price <= p.mrp && p.price >= 50_000 && p.price < 2_000_00 && !["sunglasses", "accessories", "innerwear", "perfumes"].includes(p.category);
const product = MOCK_PRODUCTS.find(ok)!;
const [S1, S2] = product.sizes.map((s) => s.label);
const cheaper = MOCK_PRODUCTS.find((p) => ok(p) && p.id !== product.id && p.price < product.price) ?? null;
const dearer = MOCK_PRODUCTS.find((p) => ok(p) && p.id !== product.id && p.price > product.price) ?? null;
let n = 0;
const key = () => `m3b-key-${String(++n).padStart(6, "0")}-${Math.random().toString(36).slice(2, 10)}`;

for (const target of testTargets()) {
  describe(`POS exchange contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const deps = (): ReturnDeps => ({
      store: s.pos,
      locations: s.locations,
      shifts: s.shifts,
      sales: s.sales,
      commerce: s.commerce,
      stock: s.stock,
      customers: s.customers,
      legal,
      wallet: { loyalty: s.loyalty, credit: s.credit, giftCards: s.giftCards, returns: s.posReturns },
      returns: s.posReturns,
    });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: { ...emptyDraft("store"), name: "Exchange store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 9, Swap Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
      const moves = [product, cheaper, dearer].filter(Boolean).flatMap((p) => p!.sizes.slice(0, 2).map((z) => ({ locationCode: STORE, productId: p!.id, size: z.label, delta: 30, reason: "receive" as const })));
      await s.stock.apply("m3b-receive-qxc-01", moves, { actor: null, note: "test" });
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    async function till() {
      const { pairingCode } = await createDevice(deps(), { storeCode: STORE, name: `Till ${Math.random().toString(36).slice(2, 6)}` });
      const { device, credential } = await enrolDevice(deps(), { code: pairingCode });
      const { staff, setupCode } = await createPosStaff(deps(), { name: `lead ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode: STORE, role: "store_lead" }] });
      await setPin(deps(), device, { staffId: staff.id, setupCode, pin: "482910" });
      const ctx = await posContext(deps(), credential, (await signIn(deps(), device, { staffId: staff.id, pin: "482910" })).token, "pos.return_receipt");
      await openShift(deps(), ctx, { float: { notes: { "50000": 10 } } });
      return { device, ctx };
    }
    const level = async (pid: string, size: string) => (await s.stock.levels({ locationCodes: [STORE], productIds: [pid] })).find((l) => l.size === size)?.onHand ?? 0;
    const buy = async (ctx: Awaited<ReturnType<typeof till>>["ctx"], size = S1) => (await completeSale(deps(), ctx, { key: key(), lines: [{ productId: product.id, size, qty: 1 }], tenders: [{ type: "cash", tendered: 1_000_000 }] })).sale;

    it("POS-RET-02 size swap: credit note + new bill paid fully with exchange credit; no money moves; stock both ways", async () => {
      const { ctx } = await till();
      const sale = await buy(ctx);
      const [a1, a2] = [await level(product.id, S1), await level(product.id, S2)];
      const k = key();
      const input = { saleId: sale.id, key: k, lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "size", newLines: [{ productId: product.id, size: S2, qty: 1 }] };
      const r = await exchange(deps(), ctx, input);
      expect(r.ret.to).toBe("exchange");
      expect(r.ret.refunds).toEqual([{ type: "exchange", amount: r.ret.totals.value, returnId: r.ret.id }]);
      expect(r.ret.totals.refunded).toBe(r.ret.totals.value); // nothing paid out
      expect(r.sale.tenders).toEqual([{ type: "exchange", amount: r.sale.totals.total, returnId: r.ret.id, returnNumber: r.ret.number }]);
      expect(r.sale.totals.payable).toBe(r.sale.totals.total);
      expect([await level(product.id, S1), await level(product.id, S2)]).toEqual([a1 + 1, a2 - 1]);
      expect(await s.credit.balance(exchangeOwner(r.ret.id))).toBe(r.ret.totals.value - r.sale.totals.total);
      // Same key: same documents, nothing twice.
      const again = await exchange(deps(), ctx, input);
      expect(again).toMatchObject({ replay: true, ret: { number: r.ret.number }, sale: { number: r.sale.number } });
      expect([await level(product.id, S1), await level(product.id, S2)]).toEqual([a1 + 1, a2 - 1]);
      // The register can't make an exchange credit by itself.
      await expect(createReturn(deps(), ctx, { saleId: sale.id, key: key(), lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "size", to: "exchange" })).rejects.toMatchObject({ code: "invalid_input" });
      // Voiding the new bill puts the exchange credit back on the credit note.
      await voidSale(deps(), ctx, { id: r.sale.id, reason: "Changed again" });
      expect(await s.credit.balance(exchangeOwner(r.ret.id))).toBe(r.ret.totals.value);
    });

    it("cheaper item: the difference goes back the way the bill was paid; dearer item: the customer pays the difference", async () => {
      const { ctx, device } = await till();
      if (cheaper) {
        const sale = await buy(ctx);
        const r = await exchange(deps(), ctx, { saleId: sale.id, key: key(), lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "changed_mind", newLines: [{ productId: cheaper.id, size: cheaper.sizes[0].label, qty: 1 }] });
        const kept = r.ret.refunds.find((p) => p.type === "exchange")!.amount;
        const cash = r.ret.refunds.find((p) => p.type === "cash")?.amount ?? 0;
        expect(kept).toBe(r.sale.totals.total);
        expect(Math.abs(kept + cash - r.ret.totals.value)).toBeLessThanOrEqual(50); // cash rounds to the rupee
        expect((await s.shifts.openFor(device.id))!.cashRefunds).toBe(cash);
      }
      if (dearer) {
        const sale = await buy(ctx);
        const newLines = [{ productId: dearer.id, size: dearer.sizes[0].label, qty: 1 }];
        const k = key();
        const before = (await s.posReturns.list({ saleId: sale.id })).length;
        await expect(exchange(deps(), ctx, { saleId: sale.id, key: k, lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "changed_mind", newLines })).rejects.toMatchObject({ code: "invalid_input" }); // no payment for the rest
        expect((await s.posReturns.list({ saleId: sale.id })).length).toBe(before); // no credit note left behind
        const r = await exchange(deps(), ctx, { saleId: sale.id, key: k, lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "changed_mind", newLines, tenders: [{ type: "cash", tendered: 1_000_000 }] });
        expect(r.sale.tenders.map((t) => t.type).sort()).toEqual(["cash", "exchange"]);
        const ex = r.sale.tenders.find((t) => t.type === "exchange")!;
        expect(ex.amount).toBe(r.ret.totals.value);
      }
    });

    it("POS-RET-07: no paper bill — only the customer's own bills at this store, after their code", async () => {
      const { ctx, device } = await till();
      const { customer } = await s.customers.findOrCreateByPhone(`+9193${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`);
      const token = attachToken(customer.id, device.id);
      const mine = (await completeSale(deps(), ctx, { key: key(), lines: [{ productId: product.id, size: S1, qty: 1 }], tenders: [{ type: "cash", tendered: 1_000_000 }], customer: token })).sale;
      await buy(ctx); // someone else's walk-in bill
      await expect(billsForCustomer(deps(), ctx, "not-a-token")).rejects.toMatchObject({ code: "invalid_input" });
      const r = await billsForCustomer(deps(), ctx, token);
      expect(r.bills.map((b) => b.id)).toEqual([mine.id]);
      const total = (await quoteBag(deps(), ctx, { lines: [{ productId: product.id, size: S1, qty: 1 }] })).totals.total;
      expect(r.bills[0].total).toBe(Math.round(total / 100) * 100);
    });
  });
}
