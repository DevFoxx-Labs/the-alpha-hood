import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { readLegalConfig } from "@/lib/legal/config";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { attendanceSummary, clockIn, clockOut } from "@/lib/pos/attendance";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { exceptionsReport } from "@/lib/pos/reports";
import { completeSale, type SaleDeps } from "@/lib/pos/sale";
import { openShift } from "@/lib/pos/shifts";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M6: clock-in / out (POS-AUTH-06) and staff purchases (POS-SALE-12) — memory + every configured database. */
const A = "QMA-01";
const B = "QMB-02";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 1 && p.price <= p.mrp && p.price >= 50_000 && p.price < 1_500_00)!;
const SIZE = product.sizes[0].label;
const lines = [{ productId: product.id, size: SIZE, qty: 1 }];
const cash = [{ type: "cash", tendered: 1_000_000 }];
let n = 0;
const key = () => `m6-key-${String(++n).padStart(6, "0")}-${Math.random().toString(36).slice(2, 10)}`;

for (const target of testTargets()) {
  describe(`POS M6 contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const deps = (): SaleDeps => ({ store: s.pos, locations: s.locations, shifts: s.shifts, sales: s.sales, commerce: s.commerce, stock: s.stock, customers: s.customers, legal });
    const draft = (name: string) => ({ ...emptyDraft("store"), name, status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 6, Staff Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: A, draft: draft("Staff store") });
      await createLocation(s.locations, { code: B, draft: draft("Second staff store") });
      await s.stock.apply("m6-receive", [{ locationCode: A, productId: product.id, size: SIZE, delta: 40, reason: "receive" }], { actor: null, note: "seed" });
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
      vi.stubEnv("POS_STAFF_DISCOUNT_PCT", "20");
      vi.stubEnv("POS_STAFF_PURCHASE_LIMIT_INR", String(Math.floor((product.price * 1.5) / 100)));
    });

    async function team(store = A) {
      const { pairingCode } = await createDevice(deps(), { storeCode: store, name: `Till ${Math.random().toString(36).slice(2, 6)}` });
      const { device, credential } = await enrolDevice(deps(), { code: pairingCode });
      const mk = async (role: "pos_cashier" | "store_lead", pin: string) => {
        const { staff, setupCode } = await createPosStaff(deps(), { name: `${role} ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode: store, role }] });
        await setPin(deps(), device, { staffId: staff.id, setupCode, pin });
        return { staff, ctx: await posContext(deps(), credential, (await signIn(deps(), device, { staffId: staff.id, pin })).token, "pos.tender") };
      };
      return { cashier: await mk("pos_cashier", "482910"), lead: await mk("store_lead", "739156"), buyer: await mk("pos_cashier", "551903") };
    }

    it("POS-AUTH-06: one open clock-in per person (also in parallel); clock out only where you clocked in; hours summary", async () => {
      const a = await team(A);
      const b = await team(B);
      const race = await Promise.allSettled([clockIn(s.attendance, a.cashier.ctx), clockIn(s.attendance, a.cashier.ctx)]);
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      // Same person signed in at another store's register: can't clock out there.
      const elsewhere = { ...b.cashier.ctx, staff: a.cashier.ctx.staff };
      await expect(clockOut(s.attendance, elsewhere)).rejects.toMatchObject({ status: 403 });
      const later = new Date(Date.now() + 90 * 60_000);
      const out = await clockOut(s.attendance, a.cashier.ctx, later);
      expect(out.outAt).toBe(later.toISOString());
      await expect(clockOut(s.attendance, a.cashier.ctx)).rejects.toMatchObject({ code: "conflict" });
      const rows = await s.attendance.list({ staffId: a.cashier.staff.id });
      expect(attendanceSummary(rows, later)[0]).toMatchObject({ staffId: a.cashier.staff.id, days: 1, hours: 1.5, clockedInNow: false });
      expect((await clockIn(s.attendance, a.cashier.ctx)).outAt).toBeNull(); // can clock in again
    });

    it("POS-SALE-12: staff discount with a lead's PIN — never the buyer or the cashier; monthly limit; no extra hand discounts", async () => {
      const { cashier, lead, buyer } = await team(A);
      await openShift(deps(), cashier.ctx, { float: { notes: { "50000": 2 } } });
      const sp = { staffId: buyer.staff.id };
      await expect(completeSale(deps(), cashier.ctx, { key: key(), lines, tenders: cash, staffPurchase: sp })).rejects.toMatchObject({ code: "needs_approval" });
      await expect(completeSale(deps(), cashier.ctx, { key: key(), lines, tenders: cash, staffPurchase: sp, approver: { staffId: buyer.staff.id, pin: "551903" } })).rejects.toMatchObject({ code: "forbidden" });
      await expect(completeSale(deps(), cashier.ctx, { key: key(), lines, tenders: cash, staffPurchase: sp, approver: { staffId: cashier.staff.id, pin: "482910" } })).rejects.toMatchObject({ code: "forbidden" });
      await expect(completeSale(deps(), cashier.ctx, { key: key(), lines, tenders: cash, staffPurchase: sp, adjustments: [{ scope: "bag", kind: "percent", value: 500, reason: "regular" }], approver: { staffId: lead.staff.id, pin: "739156" } })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(completeSale(deps(), cashier.ctx, { key: key(), lines, tenders: cash, adjustments: [{ scope: "bag", kind: "percent", value: 500, reason: "staff" }] })).rejects.toMatchObject({ code: "invalid_input" }); // "staff" can't be typed
      const { sale } = await completeSale(deps(), cashier.ctx, { key: key(), lines, tenders: cash, staffPurchase: sp, approver: { staffId: lead.staff.id, pin: "739156" } });
      expect(sale.staffPurchase).toMatchObject({ buyerId: buyer.staff.id, percent: 20, approverId: lead.staff.id });
      expect(sale.manual!.shareBp).toBe(2000);
      // Limit ≈ 1.5 × one piece: a second piece this month goes over.
      await expect(completeSale(deps(), cashier.ctx, { key: key(), lines, tenders: cash, staffPurchase: sp, approver: { staffId: lead.staff.id, pin: "739156" } })).rejects.toMatchObject({ code: "forbidden" });
      const ex = await exceptionsReport({ sales: s.sales, returns: s.posReturns, shifts: s.shifts, deposits: s.deposits, commerce: s.commerce }, { storeCode: A, from: sale.businessDate, to: sale.businessDate });
      expect(ex.rows.find((r) => r.kind === "staff_purchase")).toMatchObject({ staffId: buyer.staff.id, approverId: lead.staff.id });
      vi.stubEnv("POS_STAFF_DISCOUNT_PCT", "0");
      await expect(completeSale(deps(), cashier.ctx, { key: key(), lines, tenders: cash, staffPurchase: sp, approver: { staffId: lead.staff.id, pin: "739156" } })).rejects.toMatchObject({ code: "not_ready" });
    });
  });
}
