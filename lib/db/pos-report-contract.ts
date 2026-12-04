import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { readLegalConfig } from "@/lib/legal/config";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { gstinCheckChar } from "@/lib/pos/customers";
import { cashReport, commissionReport, exceptionsReport, gstCsv, gstReport, type ReportDeps, salesReport } from "@/lib/pos/reports";
import { createReturn, type ReturnDeps } from "@/lib/pos/returns";
import { completeSale, voidSale } from "@/lib/pos/sale";
import { closeShift, moveCash, openShift } from "@/lib/pos/shifts";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M5 reports & loss prevention (POS-RPT-02…06) — memory + every configured database. */
const STORE = "QRP-01";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 1 && p.price <= p.mrp && p.price >= 50_000 && p.price < 1_500_00 && !["sunglasses", "accessories", "innerwear", "perfumes"].includes(p.category))!;
const SIZE = product.sizes[0].label;
const lines = (qty = 1) => [{ productId: product.id, size: SIZE, qty }];
const cash = [{ type: "cash", tendered: 1_000_000 }];
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
let n = 0;
const key = () => `m5-key-${String(++n).padStart(6, "0")}-${Math.random().toString(36).slice(2, 10)}`;

for (const target of testTargets()) {
  describe(`POS reports contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const deps = (): ReturnDeps => ({ store: s.pos, locations: s.locations, shifts: s.shifts, sales: s.sales, commerce: s.commerce, stock: s.stock, customers: s.customers, legal, wallet: { loyalty: s.loyalty, credit: s.credit, giftCards: s.giftCards, returns: s.posReturns }, returns: s.posReturns });
    const rdeps = (): ReportDeps => ({ sales: s.sales, returns: s.posReturns, shifts: s.shifts, deposits: s.deposits, commerce: s.commerce });
    let ids: { cashier: string; lead: string } = { cashier: "", lead: "" };
    let saleNumbers: string[] = [];

    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: { ...emptyDraft("store"), name: "Report store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 3, Report Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
      await s.stock.apply("m5-receive", [{ locationCode: STORE, productId: product.id, size: SIZE, delta: 50, reason: "receive" }], { actor: null, note: "seed" });
      vi.stubEnv("POS_ENABLED", "true");
      // One day at the store: 3 bills (one B2B, one with a hand discount), one void, one return, one no-sale, a close.
      const { pairingCode } = await createDevice(deps(), { storeCode: STORE, name: "Report till" });
      const { device, credential } = await enrolDevice(deps(), { code: pairingCode });
      const mk = async (role: "pos_cashier" | "store_lead", pin: string) => {
        const { staff, setupCode } = await createPosStaff(deps(), { name: `${role} Rep`, assignments: [{ storeCode: STORE, role }] });
        await setPin(deps(), device, { staffId: staff.id, setupCode, pin });
        return staff;
      };
      const cashier = await mk("pos_cashier", "482910");
      const lead = await mk("store_lead", "739156");
      ids = { cashier: cashier.id, lead: lead.id };
      const ctx = await posContext(deps(), credential, (await signIn(deps(), device, { staffId: cashier.id, pin: "482910" })).token, "pos.tender");
      const leadCtx = await posContext(deps(), credential, (await signIn(deps(), device, { staffId: lead.id, pin: "739156" })).token, "pos.tender");
      await openShift(deps(), ctx, { float: { notes: { "50000": 4 } } });
      const a = await completeSale(deps(), ctx, { key: key(), lines: lines(2), tenders: cash });
      const b2bGstin = `27AAPFU0939F1Z${""}`.slice(0, 14);
      const b = await completeSale(deps(), ctx, { key: key(), lines: lines(1), tenders: cash, buyer: { gstin: `${b2bGstin}${gstinCheckChar(b2bGstin)}`, legalName: "Uniform Co", address: "Plot 1, MIDC, Pune" } });
      const c = await completeSale(deps(), leadCtx, { key: key(), lines: [{ ...lines(1)[0], salespersonId: cashier.id }], tenders: cash, adjustments: [{ scope: "bag", kind: "percent", value: 500, reason: "regular" }] });
      const v = await completeSale(deps(), ctx, { key: key(), lines: lines(1), tenders: cash });
      await voidSale(deps(), leadCtx, { id: v.sale.id, reason: "Wrong item" });
      await createReturn(deps(), ctx, { saleId: a.sale.id, key: key(), lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "size", to: "original" });
      await moveCash(deps(), ctx, { type: "no_sale", amount: 0, reason: "Change for a customer" });
      saleNumbers = [a.sale.number, b.sale.number, c.sale.number, v.sale.number];
      const sh = (await s.shifts.openFor(device.id))!;
      const expected = sh.floatTotal + sh.cashSales - sh.cashRefunds;
      await closeShift(deps(), ctx, { counted: { notes: { "50000": 4 }, coins: expected - sh.floatTotal - 5_000 } });
      await s.deposits.create({ id: `dep_${"a".repeat(20)}`, storeCode: STORE, businessDate: today(), depositedOn: today(), amount: 100_000, bank: "Test Bank", slipNo: "M5-1", note: "", recordedBy: lead.id, recordedByName: lead.name, recordedAt: new Date().toISOString(), status: "recorded", review: null, version: 1 });
    }, 180_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    it("POS-RPT-02 sales: voids left out, the return subtracted, splits add up, attach rate", async () => {
      const r = await salesReport(rdeps(), { storeCode: STORE, from: today(), to: today() });
      expect(r.totals).toMatchObject({ bills: 3, voided: 1, units: 4 });
      expect(r.totals.net).toBe(r.totals.sales - r.totals.returns);
      expect(r.totals.returns).toBeGreaterThan(0);
      expect(r.by.cashier.reduce((n, x) => n + x.sales, 0)).toBe(r.totals.sales);
      expect(r.by.hour.reduce((n, x) => n + x.bills, 0)).toBe(3);
      expect(r.by.salesperson.find((x) => x.key === ids.cashier)!.units).toBe(4); // the lead's bill was sold by the cashier
      expect(Object.values(r.tenders).reduce((a, b) => a + b, 0)).toBe(r.totals.sales);
      expect(r.totals.attachRate).toBe(0);
    });

    it("POS-RPT-03 cash: the Z per cashier shows the ₹50 short; cash taken vs deposited per day", async () => {
      const r = await cashReport(rdeps(), { storeCode: STORE, from: today(), to: today() });
      expect(r.perCashier.find((x) => x.staffId === ids.cashier)).toMatchObject({ shifts: 1, variance: -5_000, short: 1 });
      const day = r.depositsVsCash.find((d) => d.day === today())!;
      expect(day.deposited).toBe(100_000);
      expect(day.gap).toBe(day.cashTaken - 100_000);
    });

    it("POS-RPT-04 exceptions: discount, void, no-sale and the return — each with who and when; per-person totals", async () => {
      const r = await exceptionsReport(rdeps(), { storeCode: STORE, from: today(), to: today() });
      const kinds = r.rows.map((x) => x.kind).sort();
      expect(kinds).toEqual(["discount", "no_sale", "own_sale_return", "void"]); // the cashier returned their own sale
      expect(r.rows.find((x) => x.kind === "void")!.approverId).toBe(null); // the lead voided it themself
      expect(r.perPerson.find((x) => x.staffId === ids.cashier)!.counts.no_sale).toBe(1);
    });

    it("POS-RPT-05 GST: B2C vs B2B, HSN, credit notes and the document series; CSV is formula-safe", async () => {
      const month = today().slice(0, 7);
      const g = await gstReport(rdeps(), STORE, month);
      expect(g.gstin).toBe("27ABCDE1234F1Z5");
      expect(g.b2b).toHaveLength(1);
      expect(g.b2b[0].buyer).toBe("Uniform Co");
      const all = g.hsn.reduce((n, h) => n + h.value, 0);
      expect(all).toBe(g.b2c.reduce((n, r) => n + r.value, 0) + g.b2b.reduce((n, r) => n + r.value, 0));
      expect(g.creditNotes).toHaveLength(1);
      expect(g.documents.invoices).toMatchObject({ total: 4, cancelled: 1, first: [...saleNumbers].sort()[0], last: [...saleNumbers].sort()[3] });
      const csv = gstCsv({ ...g, b2b: [{ ...g.b2b[0], buyer: "=HYPERLINK(\"x\")" }] });
      expect(csv).toContain("\"'=HYPERLINK");
      expect(csv.split("\r\n")[0]).toContain("section");
    });

    it("POS-RPT-06 commission: sales minus returns of the person's lines", async () => {
      const r = await commissionReport(rdeps(), { storeCode: STORE, from: today(), to: today() });
      const c = r.people.find((x) => x.staffId === ids.cashier)!;
      expect(c.returns).toBeGreaterThan(0);
      expect(c.net).toBe(c.sales - c.returns);
    });
  });
}
