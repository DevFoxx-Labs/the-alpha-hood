import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { readLegalConfig } from "@/lib/legal/config";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { attachToken } from "@/lib/pos/customers";
import { completeSale, quoteBag, type SaleDeps } from "@/lib/pos/sale";
import { openShift } from "@/lib/pos/shifts";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M2b: coupons, manual discounts / overrides with limits and approvals, salesperson — memory + every database. */
const STORE = "QPR-01";
const OTHER = "QPR-02";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 1 && p.price <= p.mrp && p.price >= 50_000 && p.price < 2_000_00)!;
const SIZE = product.sizes[0].label;
const lines = [{ productId: product.id, size: SIZE, qty: 1 }];
const cash = [{ type: "cash", tendered: 1_000_000 }];
let n = 0;
const key = () => `m2b-sale-key-${String(++n).padStart(6, "0")}-${Math.random().toString(36).slice(2, 8)}`;
const pct = (bp: number) => [{ scope: "bag", kind: "percent", value: bp, reason: "regular" }];

for (const target of testTargets()) {
  describe(`POS promotions contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const deps = (): SaleDeps => ({ store: s.pos, locations: s.locations, shifts: s.shifts, sales: s.sales, commerce: s.commerce, stock: s.stock, customers: s.customers, legal });
    const draft = (name: string) => ({ ...emptyDraft("store"), name, status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 6, Offer Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: draft("Offer store") });
      await createLocation(s.locations, { code: OTHER, draft: { ...draft("Other offer store"), gstin: "" } });
      await s.stock.apply("m2b-receive-qpr-01", [{ locationCode: STORE, productId: product.id, size: SIZE, delta: 40, reason: "receive" }], { actor: null, note: "test" });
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
      const mk = async (role: "pos_cashier" | "store_lead", pin: string, store = STORE) => {
        const { staff, setupCode } = await createPosStaff(deps(), { name: `${role} ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode: store, role }] });
        if (store === STORE) await setPin(deps(), device, { staffId: staff.id, setupCode, pin });
        return staff;
      };
      const cashier = await mk("pos_cashier", "482910");
      const lead = await mk("store_lead", "739156");
      const outsider = await mk("pos_cashier", "000000", OTHER);
      const ctx = await posContext(deps(), credential, (await signIn(deps(), device, { staffId: cashier.id, pin: "482910" })).token, "pos.tender");
      const leadCtx = await posContext(deps(), credential, (await signIn(deps(), device, { staffId: lead.id, pin: "739156" })).token, "pos.tender");
      await openShift(deps(), ctx, { float: { notes: { "50000": 1 } } });
      return { device, ctx, leadCtx, cashier, lead, outsider };
    }

    it("POS-SALE-05: a cashier's discount needs a lead's PIN; the lead's covers 10%; above that nobody at the counter; GST on what is paid", async () => {
      const { ctx, leadCtx, lead, cashier } = await till();
      const q = await quoteBag(deps(), ctx, { lines, adjustments: pct(500) });
      expect(q.manual).toMatchObject({ needsApproval: true, overCounterLimit: false, shareBp: 500 });
      expect(q.totals.taxable + q.totals.cgst + q.totals.sgst).toBe(q.totals.total);
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: cash, adjustments: pct(500) })).rejects.toMatchObject({ code: "needs_approval" });
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: cash, adjustments: pct(500), approver: { staffId: cashier.id, pin: "482910" } })).rejects.toMatchObject({ code: "forbidden" }); // self
      const { sale } = await completeSale(deps(), ctx, { key: key(), lines, tenders: cash, adjustments: pct(500), approver: { staffId: lead.id, pin: "739156" } });
      expect(sale.manual).toMatchObject({ approverId: lead.id, shareBp: 500, items: [{ scope: "bag", reason: "regular" }] });
      expect(sale.lines[0].manualDiscount).toBe(sale.manual!.total);
      expect(sale.lines[0].net).toBe(product.price - sale.manual!.total - (sale.lines[0].discount - sale.manual!.total));
      expect(sale.totals.taxable + sale.totals.cgst + sale.totals.sgst).toBe(sale.totals.total);
      // The lead alone: 10% fine, 15% refused for everyone at the counter.
      expect((await completeSale(deps(), leadCtx, { key: key(), lines, tenders: cash, adjustments: pct(1_000) })).sale.manual!.approverId).toBeNull();
      await expect(completeSale(deps(), leadCtx, { key: key(), lines, tenders: cash, adjustments: pct(1_500) })).rejects.toMatchObject({ code: "forbidden" });
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: cash, adjustments: pct(1_500), approver: { staffId: lead.id, pin: "739156" } })).rejects.toMatchObject({ code: "forbidden" });
    });

    it("POS-SALE-05 price override: lead only (or a lead's PIN); never above the tag price; shown as a discount", async () => {
      const { ctx, leadCtx, lead } = await till();
      const lower = Math.floor((product.price * 0.95) / 100) * 100;
      const over = [{ scope: "line", productId: product.id, size: SIZE, kind: "price", value: lower, reason: "price_match" }];
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: cash, adjustments: over })).rejects.toMatchObject({ code: "needs_approval" });
      const byLead = await completeSale(deps(), leadCtx, { key: key(), lines, tenders: cash, adjustments: over });
      expect(byLead.sale.lines[0]).toMatchObject({ unitMrp: product.mrp, unitPrice: product.price });
      expect(byLead.sale.lines[0].manualDiscount).toBeGreaterThan(0);
      expect((await completeSale(deps(), ctx, { key: key(), lines, tenders: cash, adjustments: over, approver: { staffId: lead.id, pin: "739156" } })).sale.manual!.approverId).toBe(lead.id);
      await expect(completeSale(deps(), leadCtx, { key: key(), lines, tenders: cash, adjustments: [{ ...over[0], value: product.price + 100_00 }] })).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("POS-SALE-04: once-per-customer coupons need the customer; used once; unknown codes refused", async () => {
      const { ctx, device } = await till();
      await expect(quoteBag(deps(), ctx, { lines, coupon: "NOPE123" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: cash, coupon: "ALPHA10" })).rejects.toMatchObject({ code: "invalid_input" });
      const { customer } = await s.customers.findOrCreateByPhone(`+9197${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`);
      const token = attachToken(customer.id, device.id);
      const q = await quoteBag(deps(), ctx, { lines, coupon: "alpha10", customer: token });
      expect(q.coupon).toMatchObject({ code: "ALPHA10", ok: true });
      const { sale } = await completeSale(deps(), ctx, { key: key(), lines, tenders: cash, coupon: "ALPHA10", customer: token });
      expect(sale.coupon).toMatchObject({ code: "ALPHA10" });
      expect(sale.coupon!.discount).toBeGreaterThan(0);
      expect((await s.customers.get(customer.id))!).toMatchObject({ orderCount: 1, couponUses: { ALPHA10: 1 } });
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: cash, coupon: "ALPHA10", customer: token })).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("POS-SALE-07: salesperson per line — default the cashier; another person of this store; never someone from another store", async () => {
      const { ctx, lead, outsider } = await till();
      const a = await completeSale(deps(), ctx, { key: key(), lines, tenders: cash });
      expect(a.sale.lines[0]).toMatchObject({ salespersonId: ctx.staff.id, salespersonName: ctx.staff.name });
      const b = await completeSale(deps(), ctx, { key: key(), lines: [{ ...lines[0], salespersonId: lead.id }], tenders: cash });
      expect(b.sale.lines[0]).toMatchObject({ salespersonId: lead.id, salespersonName: lead.name });
      await expect(completeSale(deps(), ctx, { key: key(), lines: [{ ...lines[0], salespersonId: outsider.id }], tenders: cash })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(completeSale(deps(), ctx, { key: key(), lines: [{ ...lines[0], salespersonId: "<x>" }], tenders: cash })).rejects.toMatchObject({ code: "invalid_input" });
    });
  });
}
