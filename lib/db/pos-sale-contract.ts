import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { readLegalConfig } from "@/lib/legal/config";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { completeSale, quoteBag, saleForStore, type SaleDeps } from "@/lib/pos/sale";
import { closeShift, openShift } from "@/lib/pos/shifts";
import { type StoresUnderTest, testTargets } from "./testing";

/**
 * POS-M1c selling contract (High tier: money + tax records), memory + every configured database.
 * Imported from contract.test.ts.
 */
const STORE = "QZB-01";
const OTHER = "QZB-02";
const WRONG = "QZC-03";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 2 && p.price <= p.mrp && p.price < 2_000_00)!;
const [S1, S2] = product.sizes.map((s) => s.label);
const BILL_RE = /^QZ01\/\d{4}\/\d{6}$/;
const seqOf = (n: string) => Number(n.split("/")[2]);
let keyN = 0;
const key = () => `test-sale-key-${String(++keyN).padStart(6, "0")}-${Math.random().toString(36).slice(2, 8)}`;

for (const target of testTargets()) {
  describe(`POS sales contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const deps = (): SaleDeps => ({ store: s.pos, locations: s.locations, shifts: s.shifts, sales: s.sales, commerce: s.commerce, stock: s.stock, customers: s.customers, legal });
    const draft = (name: string, gstin: string) => ({ ...emptyDraft("store"), name, status: "active", gstin, address: { line1: "Shop 3, Bill Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: draft("Bill store", "27ABCDE1234F1Z5") });
      await createLocation(s.locations, { code: OTHER, draft: draft("No GSTIN store", "") });
      await createLocation(s.locations, { code: WRONG, draft: draft("Wrong-state GSTIN store", "29ABCDE1234F1Z5") });
      await s.stock.apply("test-receive-qzb-01", [
        { locationCode: STORE, productId: product.id, size: S1, delta: 10, reason: "receive" },
        { locationCode: STORE, productId: product.id, size: S2, delta: 1, reason: "receive" },
      ], { actor: null, note: "test stock" });
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    async function till(storeCode = STORE) {
      const { pairingCode } = await createDevice(deps(), { storeCode, name: `Till ${Math.random().toString(36).slice(2, 6)}` });
      const { device, credential } = await enrolDevice(deps(), { code: pairingCode });
      const { staff, setupCode } = await createPosStaff(deps(), { name: `Cashier ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode, role: "pos_cashier" }] });
      await setPin(deps(), device, { staffId: staff.id, setupCode, pin: "482910" });
      const { token } = await signIn(deps(), device, { staffId: staff.id, pin: "482910" });
      return { device, ctx: await posContext(deps(), credential, token, "pos.tender") };
    }
    const float = { notes: { "50000": 2 }, coins: 0 };
    const onHand = async (size: string) => (await s.stock.levels({ locationCodes: [STORE], productIds: [product.id] })).find((l) => l.size === size)?.onHand ?? 0;

    it("POS-SALE-03: the bag is priced from the catalogue on the server (CGST + SGST in the store's state)", async () => {
      const { ctx } = await till();
      const q = await quoteBag(deps(), ctx, { lines: [{ productId: product.id, size: S1, qty: 2, unitPrice: 1, price: 1 }] });
      expect(q.lines[0]).toMatchObject({ productId: product.id, size: S1, qty: 2, unitMrp: product.mrp, unitPrice: product.price });
      expect(q.totals.cgst + q.totals.sgst).toBe(q.lines.reduce((n, l) => n + l.net - l.taxable, 0));
      expect(q.totals.taxable + q.totals.cgst + q.totals.sgst).toBe(q.totals.total);
      expect(q.stock[0].here).toBeGreaterThan(0);
      await expect(quoteBag(deps(), ctx, { lines: [{ productId: product.id, size: "XXXL-NOPE", qty: 1 }] })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(quoteBag(deps(), ctx, { lines: [] })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(quoteBag(deps(), ctx, { lines: [{ productId: product.id, size: S1, qty: 0 }] })).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("POS-PAY-01/07, POS-BILL-02: cash sale → bill number, stock down, drawer up, change; a retry is the same bill", async () => {
      const { ctx, device } = await till();
      await expect(completeSale(deps(), ctx, { key: key(), lines: [{ productId: product.id, size: S1, qty: 1 }], tenders: [{ type: "cash", tendered: 500_000 }] })).rejects.toMatchObject({ code: "conflict" }); // no shift
      await openShift(deps(), ctx, { float });
      const before = await onHand(S1);
      const k = key();
      const input = { key: k, lines: [{ productId: product.id, size: S1, qty: 1 }], tenders: [{ type: "cash", tendered: 500_000 }] };
      const { sale, replay } = await completeSale(deps(), ctx, input);
      expect(replay).toBe(false);
      expect(sale.number).toMatch(BILL_RE);
      expect(sale.number.length).toBeLessThanOrEqual(16);
      expect(sale.totals.payable % 100).toBe(0);
      expect(sale.totals.payable - sale.totals.total).toBe(sale.totals.roundOff);
      expect(sale.tenders[0]).toMatchObject({ type: "cash", amount: sale.totals.payable, tendered: 500_000, change: 500_000 - sale.totals.payable });
      expect(sale.seller).toMatchObject({ legalName: "Test Apparel Pvt Ltd", gstin: "27ABCDE1234F1Z5", state: "Maharashtra" });
      expect(await onHand(S1)).toBe(before - 1);
      const again = await completeSale(deps(), ctx, input);
      expect(again).toMatchObject({ replay: true, sale: { number: sale.number } });
      expect(await onHand(S1)).toBe(before - 1);
      const shift = (await s.shifts.openFor(device.id))!;
      expect(shift).toMatchObject({ cashSales: sale.totals.payable, sales: sale.totals.payable });
      const { z } = await closeShift(deps(), ctx, { counted: { notes: { "50000": 2 }, coins: sale.totals.payable } });
      expect(z).toMatchObject({ variance: 0, cashSales: sale.totals.payable });
    });

    it("POS-PAY-03/04: split card + cash; card can't exceed the bill; tenders must add up; slips validated", async () => {
      const { ctx } = await till();
      await openShift(deps(), ctx, { float });
      const lines = [{ productId: product.id, size: S1, qty: 1 }];
      const q = await quoteBag(deps(), ctx, { lines });
      const total = q.totals.total;
      const card = { type: "card", rrn: "123456789012", approval: "A1B2C3", last4: "4242" };
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: [{ ...card, amount: total + 100 }] })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: [{ ...card, amount: total - 100 }] })).rejects.toMatchObject({ code: "invalid_input" }); // short, no cash
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: [{ ...card, amount: total, last4: "4242424242424242" }] })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: [{ ...card, amount: 10_000 }, { type: "upi_edc", amount: 10_000, rrn: "123456789012" }] })).rejects.toMatchObject({ code: "invalid_input" }); // same slip twice
      await expect(completeSale(deps(), ctx, { key: "short", lines, tenders: [{ ...card, amount: total }] })).rejects.toMatchObject({ code: "invalid_input" });
      const exact = await completeSale(deps(), ctx, { key: key(), lines, tenders: [{ ...card, amount: total }] });
      expect(exact.sale.totals).toMatchObject({ roundOff: 0, payable: total });
      expect(JSON.stringify(exact.sale)).not.toMatch(/4242424242/);
      const split = await completeSale(deps(), ctx, { key: key(), lines, tenders: [{ ...card, rrn: "223456789012", amount: 10_000 }, { type: "cash", tendered: 500_000 }] });
      const cash = split.sale.tenders.find((t) => t.type === "cash")!;
      expect(cash.amount + 10_000).toBe(split.sale.totals.payable);
      expect(seqOf(split.sale.number)).toBe(seqOf(exact.sale.number) + 1);
    });

    it("POS-PAY-07: short stock refuses the bill and burns no number; parallel sales get unique, consecutive numbers", async () => {
      const { ctx } = await till();
      await openShift(deps(), ctx, { float });
      const card = (rrn: string, amount: number) => ({ type: "card", rrn, approval: "XYZ123", last4: "1111", amount });
      const one = await quoteBag(deps(), ctx, { lines: [{ productId: product.id, size: S2, qty: 2 }] });
      await expect(completeSale(deps(), ctx, { key: key(), lines: [{ productId: product.id, size: S2, qty: 2 }], tenders: [card("323456789012", one.totals.total)] })).rejects.toMatchObject({ code: "out_of_stock" });
      expect(await onHand(S2)).toBe(1);
      const q = await quoteBag(deps(), ctx, { lines: [{ productId: product.id, size: S1, qty: 1 }] });
      const runs = await Promise.allSettled([0, 1, 2, 3].map((i) => completeSale(deps(), ctx, { key: key(), lines: [{ productId: product.id, size: S1, qty: 1 }], tenders: [card(`42345678901${i}`, q.totals.total)] })));
      const made = runs.flatMap((r) => (r.status === "fulfilled" ? [r.value.sale] : []));
      expect(made).toHaveLength(4);
      const seqs = made.map((x) => seqOf(x.number)).sort((a, b) => a - b);
      expect(new Set(seqs).size).toBe(4);
      expect(seqs[3] - seqs[0]).toBe(3);
      const all = await s.sales.list({ storeCode: STORE, limit: 100 });
      const nums = all.map((x) => seqOf(x.number)).sort((a, b) => a - b);
      expect(nums).toEqual(nums.map((_, i) => nums[0] + i)); // gap-free series
      expect(nums[0]).toBe(1);
    }, 30_000);

    it("POS-BILL-01: no bill without the store's GSTIN or the legal name; bills are per store", async () => {
      const other = await till(OTHER);
      await openShift(deps(), other.ctx, { float });
      await expect(quoteBag(deps(), other.ctx, { lines: [{ productId: product.id, size: S1, qty: 1 }] })).rejects.toMatchObject({ code: "not_ready" });
      const wrong = await till(WRONG);
      await expect(quoteBag(deps(), wrong.ctx, { lines: [{ productId: product.id, size: S1, qty: 1 }] })).rejects.toMatchObject({ code: "not_ready" }); // Karnataka GSTIN, Maharashtra store
      const { ctx } = await till();
      await openShift(deps(), ctx, { float });
      const noLegal = { ...deps(), legal: readLegalConfig({}) };
      await expect(quoteBag(noLegal, ctx, { lines: [{ productId: product.id, size: S1, qty: 1 }] })).rejects.toMatchObject({ code: "not_ready" });
      const [mine] = await s.sales.list({ storeCode: STORE, limit: 1 });
      expect((await saleForStore(deps(), ctx, mine.id)).number).toBe(mine.number);
      await expect(saleForStore(deps(), other.ctx, mine.id)).rejects.toMatchObject({ status: 404 });
      await expect(saleForStore(deps(), ctx, "../etc")).rejects.toMatchObject({ status: 404 });
    });
  });
}
