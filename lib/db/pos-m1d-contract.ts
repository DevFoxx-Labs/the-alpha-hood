import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { readLegalConfig } from "@/lib/legal/config";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDemoGateway, type DemoGateway } from "@/lib/payments/gateway";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { recordDeposit, reviewDeposit, storeDay } from "@/lib/pos/deposits";
import { completeSale, quoteBag, reprintSale, voidSale } from "@/lib/pos/sale";
import { closeShift, openShift } from "@/lib/pos/shifts";
import { cancelUpiQr, checkUpiQr, startUpiQr, type UpiDeps } from "@/lib/pos/upi";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M1d: void, reprint, UPI QR, bank deposits, store day — memory + every configured database. */
const STORE = "QVD-01";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 1 && p.price <= p.mrp && p.price < 2_000_00)!;
const SIZE = product.sizes[0].label;
let n = 0;
const key = () => `m1d-sale-key-${String(++n).padStart(6, "0")}-${Math.random().toString(36).slice(2, 8)}`;
const lines = [{ productId: product.id, size: SIZE, qty: 1 }];

for (const target of testTargets()) {
  describe(`POS M1d contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    let gateway: DemoGateway;
    const deps = (): UpiDeps => ({ store: s.pos, locations: s.locations, shifts: s.shifts, sales: s.sales, commerce: s.commerce, stock: s.stock, customers: s.customers, legal, payments: s.posPayments, gateway });
    beforeAll(async () => {
      s = await target.setup();
      gateway = createDemoGateway();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: { ...emptyDraft("store"), name: "Void store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 4, Void Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
      await s.stock.apply("m1d-receive-qvd-01", [{ locationCode: STORE, productId: product.id, size: SIZE, delta: 20, reason: "receive" }], { actor: null, note: "test" });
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
      const { token } = await signIn(deps(), device, { staffId: cashier.id, pin: "482910" });
      const { token: leadToken } = await signIn(deps(), device, { staffId: lead.id, pin: "739156" });
      return { device, lead, ctx: await posContext(deps(), credential, token, "pos.tender"), leadCtx: await posContext(deps(), credential, leadToken, "pos.void") };
    }
    const onHand = async () => (await s.stock.levels({ locationCodes: [STORE], productIds: [product.id] })).find((l) => l.size === SIZE)?.onHand ?? 0;

    it("POS-BILL-07: void puts stock back and takes the cash out; a cashier needs a lead's PIN; never twice; card needs the machine void", async () => {
      const { ctx, leadCtx, lead, device } = await till();
      await openShift(deps(), ctx, { float: { notes: { "50000": 2 } } });
      const before = await onHand();
      const { sale } = await completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "cash", tendered: 500_000 }] });
      expect(await onHand()).toBe(before - 1);
      await expect(voidSale(deps(), ctx, { id: sale.id, reason: "Wrong size" })).rejects.toMatchObject({ code: "needs_approval" });
      await expect(voidSale(deps(), ctx, { id: sale.id, reason: "x", approver: { staffId: lead.id, pin: "739156" } })).rejects.toMatchObject({ code: "invalid_input" });
      const voided = await voidSale(deps(), ctx, { id: sale.id, reason: "Customer changed mind", approver: { staffId: lead.id, pin: "739156" } });
      expect(voided).toMatchObject({ status: "voided", number: sale.number, void: { approverId: lead.id, reason: "Customer changed mind" } });
      expect(await onHand()).toBe(before);
      expect((await s.shifts.openFor(device.id))!).toMatchObject({ cashSales: 0, sales: 0 });
      await expect(voidSale(deps(), leadCtx, { id: sale.id, reason: "Again" })).rejects.toMatchObject({ code: "conflict" });
      // Card bill: the store lead voids without a second PIN, but only after confirming the machine void.
      const total = (await quoteBag(deps(), ctx, { lines })).totals.total;
      const card = await completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "card", amount: total, rrn: "523456789012", approval: "AB12CD", last4: "4242" }] });
      await expect(voidSale(deps(), leadCtx, { id: card.sale.id, reason: "Double charge" })).rejects.toMatchObject({ code: "invalid_input" });
      expect((await voidSale(deps(), leadCtx, { id: card.sale.id, reason: "Double charge", machineVoided: true })).status).toBe("voided");
      // Parallel voids of one bill: one wins, stock back once.
      const third = await completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "cash", tendered: 500_000 }] });
      const mid = await onHand();
      const race = await Promise.allSettled([voidSale(deps(), leadCtx, { id: third.sale.id, reason: "Race one" }), voidSale(deps(), leadCtx, { id: third.sale.id, reason: "Race two" })]);
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await onHand()).toBe(mid + 1);
      // After the shift closes, no more voids (returns instead).
      const fourth = await completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "cash", tendered: 500_000 }] });
      const z = await closeShift(deps(), ctx, { counted: { notes: { "50000": 2 }, coins: fourth.sale.totals.payable } });
      expect(z.z.variance).toBe(0);
      await expect(voidSale(deps(), leadCtx, { id: fourth.sale.id, reason: "Too late" })).rejects.toMatchObject({ code: "conflict" });
    }, 30_000);

    it("POS-BILL-05: reprints are recorded on the bill; other stores can't reprint", async () => {
      const { ctx } = await till();
      await openShift(deps(), ctx, { float: { notes: { "50000": 1 } } });
      const { sale } = await completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "cash", tendered: 500_000 }] });
      await reprintSale(deps(), ctx, sale.id);
      const twice = await reprintSale(deps(), ctx, sale.id);
      expect(twice.reprints).toHaveLength(2);
      expect(twice.reprints![0]).toMatchObject({ by: ctx.staff.id });
      await expect(reprintSale(deps(), ctx, "sale_00000000000000000000")).rejects.toMatchObject({ status: 404 });
    });

    it("POS-PAY-02: UPI QR bills only after the gateway confirms; same QR on retry; failed / cancelled make no bill; paid-but-short is refunded", async () => {
      const { ctx } = await till();
      await openShift(deps(), ctx, { float: { notes: { "50000": 1 } } });
      const k = key();
      const p = await startUpiQr(deps(), ctx, { key: k, lines, tenders: [] });
      expect(p.qr).toMatch(/^upi:\/\/pay\?/);
      expect((await startUpiQr(deps(), ctx, { key: k, lines, tenders: [] })).id).toBe(p.id);
      expect((await checkUpiQr(deps(), ctx, p.id)).status).toBe("pending");
      expect(await s.sales.byKey(ctx.device.id, k)).toBeNull();
      gateway.simulate(p.paymentId, "succeeded");
      const done = await checkUpiQr(deps(), ctx, p.id);
      expect(done.status).toBe("completed");
      const bill = (await s.sales.get(done.saleId!))!;
      expect(bill.tenders).toEqual([{ type: "upi_qr", amount: p.amount, paymentId: p.paymentId }]);
      expect((await checkUpiQr(deps(), ctx, p.id)).saleId).toBe(bill.id); // idempotent
      await expect(voidSale(deps(), ctx, { id: bill.id, reason: "No void for QR" })).rejects.toMatchObject({ code: "conflict" });
      await expect(startUpiQr(deps(), ctx, { key: key(), lines, tenders: [{ type: "cash", tendered: 100_000 }] })).rejects.toMatchObject({ code: "invalid_input" });

      const failed = await startUpiQr(deps(), ctx, { key: key(), lines, tenders: [] });
      gateway.simulate(failed.paymentId, "failed");
      expect((await checkUpiQr(deps(), ctx, failed.id)).status).toBe("failed");
      const cancel = await startUpiQr(deps(), ctx, { key: key(), lines, tenders: [] });
      expect((await cancelUpiQr(deps(), ctx, cancel.id)).status).toBe("cancelled");
      const late = await startUpiQr(deps(), ctx, { key: key(), lines, tenders: [] });
      expect((await checkUpiQr(deps(), ctx, late.id, new Date(Date.now() + 11 * 60_000))).status).toBe("expired");

      // Paid, but the stock went meanwhile → refunded, no bill.
      const left = await onHand();
      const short = await startUpiQr(deps(), ctx, { key: key(), lines, tenders: [] });
      await s.stock.apply(`m1d-damage-${Date.now()}`, [{ locationCode: STORE, productId: product.id, size: SIZE, delta: -left, reason: "damage" }], { actor: null, note: "test" });
      gateway.simulate(short.paymentId, "succeeded");
      const refunded = await checkUpiQr(deps(), ctx, short.id);
      expect(refunded.status).toBe("refunded");
      expect(refunded.saleId).toBeNull();
    }, 30_000);

    it("POS-SHIFT-04 deposits: once per slip; dates checked; reviewed once; store day shows the queue", async () => {
      const { leadCtx } = await till();
      const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      const d = await recordDeposit({ deposits: s.deposits }, leadCtx, { businessDate: today, depositedOn: today, amount: 1_250_00, bank: "Test Bank, Baner", slipNo: "SLIP-001" });
      expect(d).toMatchObject({ status: "recorded", storeCode: STORE, slipNo: "SLIP-001" });
      await expect(recordDeposit({ deposits: s.deposits }, leadCtx, { businessDate: today, depositedOn: today, amount: 150, bank: "Test Bank", slipNo: "SLIP-002" })).rejects.toMatchObject({ code: "invalid_input" }); // paise
      await expect(recordDeposit({ deposits: s.deposits }, leadCtx, { businessDate: today, depositedOn: today, amount: 10_000, bank: "Test Bank", slipNo: "slip-001" })).rejects.toMatchObject({ code: "conflict" }); // same slip
      await expect(recordDeposit({ deposits: s.deposits }, leadCtx, { businessDate: "2999-01-01", depositedOn: "2999-01-01", amount: 10_000, bank: "Test Bank", slipNo: "SLIP-003" })).rejects.toMatchObject({ code: "invalid_input" });
      const day = await storeDay({ sales: s.sales, shifts: s.shifts, payments: s.posPayments, deposits: s.deposits }, { storeCode: STORE });
      expect(day.kpis.bills).toBeGreaterThan(0);
      expect(day.queue.some((q) => q.kind === "deposit" && q.id === d.id)).toBe(true);
      expect(day.queue.some((q) => q.kind === "void")).toBe(true);
      await expect(reviewDeposit({ deposits: s.deposits }, { id: d.id, outcome: "disputed", note: "", by: "staff_1" })).rejects.toMatchObject({ status: 422 });
      expect((await reviewDeposit({ deposits: s.deposits }, { id: d.id, outcome: "reconciled", by: "staff_1" })).status).toBe("reconciled");
      await expect(reviewDeposit({ deposits: s.deposits }, { id: d.id, outcome: "disputed", note: "late", by: "staff_1" })).rejects.toMatchObject({ status: 409 });
    });
  });
}
