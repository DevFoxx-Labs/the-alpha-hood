import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { readLegalConfig } from "@/lib/legal/config";
import { sumCoins } from "@/lib/loyalty/service";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDemoGateway } from "@/lib/payments/gateway";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { attachToken } from "@/lib/pos/customers";
import { createReturn, findBill, type ReturnDeps } from "@/lib/pos/returns";
import { completeSale, quoteBag, voidSale } from "@/lib/pos/sale";
import { closeShift, openShift } from "@/lib/pos/shifts";
import { spendToken } from "@/lib/pos/wallet";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M3a returns at the counter with the bill (POS-RET-01/03/04/06) — memory + every configured database. */
const STORE = "QRT-01";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 1 && p.price <= p.mrp && p.price >= 100_000 && p.price < 2_000_00 && !["sunglasses", "accessories", "innerwear", "perfumes"].includes(p.category))!;
const SIZE = product.sizes[0].label;
const past = new Date(Date.now() - 400 * 86_400_000);
let n = 0;
const key = (p = "m3") => `${p}-key-${String(++n).padStart(6, "0")}-${Math.random().toString(36).slice(2, 10)}`;

for (const target of testTargets()) {
  describe(`POS returns contract · ${target.name}`, () => {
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
      wallet: { loyalty: s.loyalty, credit: s.credit, giftCards: s.giftCards },
      returns: s.posReturns,
      gateway: createDemoGateway(),
    });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: { ...emptyDraft("store"), name: "Return store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 8, Return Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
      await s.stock.apply("m3-receive-qrt-01", [{ locationCode: STORE, productId: product.id, size: SIZE, delta: 60, reason: "receive" }], { actor: null, note: "test" });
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
      const mk = async (role: "pos_cashier" | "store_lead", pin: string) => {
        const { staff, setupCode } = await createPosStaff(deps(), { name: `${role} ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode: STORE, role }] });
        await setPin(deps(), device, { staffId: staff.id, setupCode, pin });
        return staff;
      };
      const cashier = await mk("pos_cashier", "482910");
      const lead = await mk("store_lead", "739156");
      const ctx = await posContext(deps(), credential, (await signIn(deps(), device, { staffId: cashier.id, pin: "482910" })).token, "pos.return_receipt");
      await openShift(deps(), ctx, { float: { notes: { "50000": 10 } } });
      return { device, ctx, lead };
    }
    const onHand = async () => (await s.stock.levels({ locationCodes: [STORE], productIds: [product.id] })).find((l) => l.size === SIZE)?.onHand ?? 0;

    it("POS-RET-01/04/06: partial return of a cash bill → credit note (own series), cash back from the drawer, stock back; never more than bought", async () => {
      const { ctx, device } = await till();
      const { sale } = await completeSale(deps(), ctx, { key: key("sale"), lines: [{ productId: product.id, size: SIZE, qty: 2 }], tenders: [{ type: "cash", tendered: 1_000_000 }] });
      const found = await findBill(deps(), ctx, sale.number.toLowerCase());
      expect(found.eligibility).toMatchObject({ open: true, lines: [{ line: 0, left: 2, reason: null }] });
      const before = await onHand();
      const { ret } = await createReturn(deps(), ctx, { saleId: sale.id, key: key(), lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "size", to: "original" });
      expect(ret.number).toMatch(/^CQR1\/\d{4}\/000001$/);
      expect(ret.number.length).toBeLessThanOrEqual(16);
      expect(ret).toMatchObject({ saleNumber: sale.number, lines: [{ qty: 1, condition: "sellable" }] });
      expect(ret.totals.taxable + ret.totals.cgst + ret.totals.sgst).toBe(ret.totals.value);
      expect(ret.refunds).toEqual([{ type: "cash", amount: ret.totals.refunded }]);
      expect(ret.totals.refunded % 100).toBe(0);
      expect(await onHand()).toBe(before + 1);
      // Damaged: no stock back. Then nothing is left.
      const { ret: r2 } = await createReturn(deps(), ctx, { saleId: sale.id, key: key(), lines: [{ line: 0, qty: 1, condition: "damaged" }], reason: "defect", to: "original" });
      expect(r2.number).toMatch(/000002$/);
      expect(await onHand()).toBe(before + 1);
      expect(ret.totals.value + r2.totals.value).toBe(sale.lines[0].net);
      await expect(createReturn(deps(), ctx, { saleId: sale.id, key: key(), lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "size", to: "original" })).rejects.toMatchObject({ code: "conflict" });
      // A returned bill can't be voided; the drawer expects the cash that left.
      await expect(voidSale(deps(), ctx, { id: sale.id, reason: "late void" })).rejects.toMatchObject({ code: "conflict" });
      const shift = (await s.shifts.openFor(device.id))!;
      expect(shift.cashRefunds).toBe(ret.totals.refunded + r2.totals.refunded);
      const { z } = await closeShift(deps(), ctx, { counted: { notes: { "50000": 10 }, coins: sale.totals.payable - shift.cashRefunds } });
      expect(z.variance).toBe(0);
    });

    it("parallel returns of the same units: one wins; a retry with the same key returns the same credit note", async () => {
      const { ctx } = await till();
      const { sale } = await completeSale(deps(), ctx, { key: key("sale"), lines: [{ productId: product.id, size: SIZE, qty: 1 }], tenders: [{ type: "cash", tendered: 1_000_000 }] });
      const k = key();
      const input = { saleId: sale.id, lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "changed_mind", to: "original" };
      const race = await Promise.allSettled([createReturn(deps(), ctx, { ...input, key: key() }), createReturn(deps(), ctx, { ...input, key: key() })]);
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const { sale: s2 } = await completeSale(deps(), ctx, { key: key("sale"), lines: [{ productId: product.id, size: SIZE, qty: 1 }], tenders: [{ type: "cash", tendered: 1_000_000 }] });
      const a = await createReturn(deps(), ctx, { ...input, saleId: s2.id, key: k });
      const b = await createReturn(deps(), ctx, { ...input, saleId: s2.id, key: k });
      expect(b).toMatchObject({ replay: true, ret: { number: a.ret.number } });
    }, 30_000);

    it("POS-RET-03: split card + coins goes back in the same shares; the card part needs the machine refund confirmed; earn shrinks", async () => {
      const { ctx, device } = await till();
      const { customer } = await s.customers.findOrCreateByPhone(`+9195${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`);
      await s.loyalty.join(customer.id);
      await s.loyalty.addCoins({ customerId: customer.id, coins: 300, kind: "adjustment", reference: `m3-seed-${customer.id}`, availableAt: past.toISOString(), expiresAt: null });
      const attach = attachToken(customer.id, device.id);
      const total = (await quoteBag(deps(), ctx, { lines: [{ productId: product.id, size: SIZE, qty: 1 }] })).totals.total;
      const k = key("sale");
      const { sale } = await completeSale(deps(), ctx, { key: k, lines: [{ productId: product.id, size: SIZE, qty: 1 }], tenders: [{ type: "coins", coins: 100 }, { type: "card", amount: total - 10_000, rrn: "923456789012", approval: "QW12ER", last4: "4242" }], customer: attach, spendToken: spendToken(customer.id, device.id, k) });
      const coinsBefore = sumCoins(await s.loyalty.coins(customer.id)).available;
      const earned = (await s.loyalty.entry(`earn:${sale.id}`))!.coins;
      const input = { saleId: sale.id, lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "size", to: "original" };
      await expect(createReturn(deps(), ctx, { ...input, key: key() })).rejects.toMatchObject({ code: "invalid_input" });
      const { ret } = await createReturn(deps(), ctx, { ...input, key: key(), machineRefunded: true });
      expect(ret.refunds).toEqual(expect.arrayContaining([{ type: "coins", amount: 10_000, coins: 100 }, { type: "card", amount: total - 10_000, last4: "4242", rrn: "923456789012" }]));
      expect(sumCoins(await s.loyalty.coins(customer.id)).available).toBe(coinsBefore + 100);
      expect(sumCoins(await s.loyalty.coins(customer.id)).pending).toBe(0); // the whole earn went back (full return)
      expect(earned).toBeGreaterThan(0);
    });

    it("store credit instead (customer on the bill); cash above ₹2,000 needs a lead; walk-in bills can't go to credit", async () => {
      const { ctx, device, lead } = await till();
      const { customer } = await s.customers.findOrCreateByPhone(`+9194${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`);
      const { sale } = await completeSale(deps(), ctx, { key: key("sale"), lines: [{ productId: product.id, size: SIZE, qty: 3 }], tenders: [{ type: "cash", tendered: 1_000_000 }], customer: attachToken(customer.id, device.id) });
      const { ret } = await createReturn(deps(), ctx, { saleId: sale.id, key: key(), lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "gift", to: "store_credit" });
      expect(ret.refunds).toEqual([{ type: "store_credit", amount: ret.totals.value }]);
      expect(await s.credit.balance(customer.id)).toBe(ret.totals.value);
      const big = { saleId: sale.id, lines: [{ line: 0, qty: 2, condition: "sellable" }], reason: "size", to: "original" };
      if (sale.lines[0].net * (2 / 3) > 2_000_00) {
        await expect(createReturn(deps(), ctx, { ...big, key: key() })).rejects.toMatchObject({ code: "needs_approval" });
        expect((await createReturn(deps(), ctx, { ...big, key: key(), approver: { staffId: lead.id, pin: "739156" } })).ret.approverId).toBe(lead.id);
      }
      const { sale: walkIn } = await completeSale(deps(), ctx, { key: key("sale"), lines: [{ productId: product.id, size: SIZE, qty: 1 }], tenders: [{ type: "cash", tendered: 1_000_000 }] });
      await expect(createReturn(deps(), ctx, { saleId: walkIn.id, key: key(), lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "size", to: "store_credit" })).rejects.toMatchObject({ code: "invalid_input" });
    });
  });
}
