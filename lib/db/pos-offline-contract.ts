import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { readLegalConfig } from "@/lib/legal/config";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { closePack, type OfflineDeps, preparePack, syncPack } from "@/lib/pos/offline";
import { offlineBill, offlineNumber, type OfflinePackView } from "@/lib/pos/offline-types";
import { closeShift, openShift } from "@/lib/pos/shifts";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M7d offline selling (POS-NFR-02) — memory + every configured database. */
const STORE = "QOF-01";
const OTHER = "QOF-02";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 2 && p.price <= p.mrp && p.price >= 50_000 && p.price < 3_000_00)!;
const SIZE = product.sizes[0].label;
const SIZE2 = product.sizes[1].label;
const ENV = { POS_OFFLINE_ENABLED: "true", POS_OFFLINE_MAX_HOURS: "4", POS_OFFLINE_BILL_LIMIT_INR: "10000" };
const float = { notes: { "50000": 2 }, coins: 0 };

for (const target of testTargets()) {
  describe(`POS offline contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const deps = (env: Record<string, string> = ENV): OfflineDeps => ({ store: s.pos, locations: s.locations, shifts: s.shifts, sales: s.sales, commerce: s.commerce, stock: s.stock, customers: s.customers, legal, offline: s.offline, env });
    const draft = (name: string) => ({ ...emptyDraft("store"), name, status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 2, Offline Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } });
    const shelf = async (size = SIZE) => (await s.stock.levels({ locationCodes: [STORE], productIds: [product.id] })).find((l) => l.size === size)?.onHand ?? 0;

    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: draft("Offline store") });
      await createLocation(s.locations, { code: OTHER, draft: draft("Other offline store") });
      await s.stock.apply("off-receive", [
        { locationCode: STORE, productId: product.id, size: SIZE, delta: 6, reason: "receive" },
        { locationCode: STORE, productId: product.id, size: SIZE2, delta: 1, reason: "receive" },
      ], { actor: null, note: "seed" });
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    async function till(store = STORE) {
      const { pairingCode } = await createDevice(deps(), { storeCode: store, name: `Till ${Math.random().toString(36).slice(2, 6)}` });
      const { device, credential } = await enrolDevice(deps(), { code: pairingCode });
      const { staff, setupCode } = await createPosStaff(deps(), { name: `Cashier ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode: store, role: "pos_cashier" }] });
      await setPin(deps(), device, { staffId: staff.id, setupCode, pin: "482910" });
      const { token } = await signIn(deps(), device, { staffId: staff.id, pin: "482910" });
      return posContext(deps(), credential, token, "pos.tender");
    }
    const bill = (pack: OfflinePackView, seq: number, lines: { productId: string; size: string; qty: number }[], at = new Date(Date.parse(pack.issuedAt) + 60_000)) => {
      const goods = lines.reduce((n, l) => n + (pack.items.find((i) => i.productId === l.productId && i.size === l.size)?.unitNet ?? 0) * l.qty, 0);
      return { seq, number: offlineNumber(pack, seq), at: at.toISOString(), lines, tendered: Math.round(goods / 100) * 100 + 10_000 };
    };

    it("prepare: off by default; needs an open shift; one pack per register; prices + own number block", async () => {
      const ctx = await till();
      await expect(preparePack(deps({}), ctx)).rejects.toMatchObject({ code: "not_ready" });
      await expect(preparePack(deps(), ctx)).rejects.toMatchObject({ code: "conflict" }); // no shift
      await openShift(deps(), ctx, { float });
      const pack = await preparePack(deps(), ctx);
      expect(pack.prefix).toMatch(/^O\d[0-9A-Z]{2}$/);
      expect(offlineNumber(pack, pack.from)).toMatch(/^O\d[0-9A-Z]{2}\/\d{4}\/000001$/);
      expect(offlineNumber(pack, pack.to).length).toBeLessThanOrEqual(16);
      expect(pack.items.find((i) => i.productId === product.id && i.size === SIZE)).toMatchObject({ unitMrp: product.mrp });
      expect(pack.billLimit).toBe(10_000_00);
      expect(JSON.stringify(pack)).not.toMatch(/customer/i); // no customer data offline
      // M7e: preparing again (the 30-minute refresh) keeps the SAME pack and numbers — also when two run at once.
      const race = await Promise.allSettled([preparePack(deps(), ctx), preparePack(deps(), ctx)]);
      for (const r of race) if (r.status === "fulfilled") expect(r.value).toMatchObject({ id: pack.id, from: pack.from, to: pack.to });
      expect(race.some((r) => r.status === "fulfilled")).toBe(true);
      // Another person on this register can't take over the pack (it must be closed first).
      const lead = await till();
      await expect(preparePack(deps(), { ...lead, device: ctx.device, storeCode: ctx.storeCode })).rejects.toMatchObject({ code: "conflict" });
    });

    it("sync: records bills with the printed number, stock down, drawer up; idempotent; never trusts the register", async () => {
      const ctx = await till();
      const shift = await openShift(deps(), ctx, { float });
      const pack = await preparePack(deps(), ctx);
      const before = await shelf();
      const b1 = bill(pack, pack.from, [{ productId: product.id, size: SIZE, qty: 2 }]);
      const r = await syncPack(deps(), ctx, { packId: pack.id, bills: [b1] });
      expect(r.results[0]).toMatchObject({ number: b1.number, status: "recorded" });
      const sale = (await s.sales.byNumber(b1.number))!;
      expect(sale).toMatchObject({ number: b1.number, shiftId: shift.id, cashierId: ctx.staff.id, offline: { packId: pack.id, short: [] } });
      expect(sale.tenders).toEqual([expect.objectContaining({ type: "cash", amount: sale.totals.payable })]);
      expect(sale.totals.payable).toBe(offlineBill(pack, b1.lines, b1.tendered).totals.payable);
      expect(await shelf()).toBe(before - 2);
      expect((await s.shifts.get(shift.id))!.cashSales).toBe(sale.totals.payable);
      // Sent twice (retry / two tabs at once) → one bill.
      const again = await Promise.all([syncPack(deps(), ctx, { packId: pack.id, bills: [b1] }), syncPack(deps(), ctx, { packId: pack.id, bills: [b1] })]);
      expect(again.flatMap((x) => x.results.map((y) => y.status))).toEqual(["already", "already"]);
      expect(await shelf()).toBe(before - 2);
      // Tampered / invalid bills are rejected, nothing recorded.
      const bad = [
        { ...bill(pack, pack.from + 1, [{ productId: product.id, size: SIZE, qty: 1 }]), number: "PU01/2627/000001" }, // not this block's number
        bill(pack, pack.to + 1, [{ productId: product.id, size: SIZE, qty: 1 }]), // outside the block
        bill(pack, pack.from + 2, [{ productId: product.id, size: SIZE, qty: 1 }], new Date(Date.parse(pack.issuedAt) - 60_000)), // before the pack
        { ...bill(pack, pack.from + 3, [{ productId: product.id, size: SIZE, qty: 1 }]), lines: [{ productId: "mock_nope", size: "M", qty: 1 }] }, // not in the price list
        { ...bill(pack, pack.from + 4, [{ productId: product.id, size: SIZE, qty: 1 }]), tendered: 100 }, // cash short
        { seq: pack.from + 5, number: offlineNumber(pack, pack.from + 5), at: new Date().toISOString(), lines: [{ productId: product.id, size: SIZE, qty: 1, unitNet: 1 }], tendered: "1" }, // shape
      ];
      const rr = await syncPack(deps(), ctx, { packId: pack.id, bills: bad });
      expect(rr.results.map((x) => x.status)).toEqual(Array(bad.length).fill("rejected"));
      expect(await shelf()).toBe(before - 2);
      // Another register can't use this pack.
      const other = await till(OTHER);
      await expect(syncPack(deps(), other, { packId: pack.id, bills: [] })).rejects.toMatchObject({ status: 404 });
      // Bill limit (₹10,000 by default; here ₹500 to hit it).
      const small = await till();
      await openShift(deps(), small, { float });
      const lowPack = await preparePack(deps({ ...ENV, POS_OFFLINE_BILL_LIMIT_INR: "500" }), small);
      expect(() => offlineBill(lowPack, [{ productId: product.id, size: SIZE, qty: 1 }], 5_000_00)).toThrow(/at most/);
      expect((await syncPack(deps(), small, { packId: lowPack.id, bills: [{ ...bill(pack, lowPack.from, [{ productId: product.id, size: SIZE, qty: 1 }]), number: offlineNumber(lowPack, lowPack.from) }] })).results[0].status).toBe("rejected");
    });

    it("a bill for more than the shelf record is recorded (it happened) with the shortfall; stock never below zero", async () => {
      const ctx = await till();
      await openShift(deps(), ctx, { float });
      const pack = await preparePack(deps(), ctx);
      expect(await shelf(SIZE2)).toBe(1);
      const b = bill(pack, pack.from, [{ productId: product.id, size: SIZE2, qty: 3 }]);
      const r = await syncPack(deps(), ctx, { packId: pack.id, bills: [b] });
      expect(r.results[0]).toMatchObject({ status: "recorded", short: [{ productId: product.id, size: SIZE2, qty: 2 }] });
      expect(await shelf(SIZE2)).toBe(0);
      expect((await s.sales.byNumber(b.number))!.offline!.short).toEqual([{ productId: product.id, size: SIZE2, qty: 2 }]);
    });

    it("close: numbers are never issued twice; printed-but-not-sent are missing; a closed pack takes no bills; the shift waits", async () => {
      const ctx = await till();
      await openShift(deps(), ctx, { float });
      const p1 = await preparePack(deps(), ctx);
      await expect(closeShift(deps(), ctx, { counted: float })).rejects.toMatchObject({ code: "conflict" });
      // Two bills sent, the register says it printed three → the third is missing, the rest unused; none reused.
      const res = await syncPack(deps(), ctx, { packId: p1.id, bills: [bill(p1, p1.from, [{ productId: product.id, size: SIZE, qty: 1 }]), bill(p1, p1.from + 1, [{ productId: product.id, size: SIZE, qty: 1 }])], close: { lastUsed: p1.from + 2 } });
      expect(res.closed).toEqual({ missing: [p1.from + 2] });
      const closed = (await s.offline.get(p1.id))!;
      expect(closed.unused).toHaveLength(p1.to - p1.from - 2);
      // M7e security review: the exploit path — close early without saying what was printed, then add bills to the
      // closed pack and get the same numbers again on the next pack — is closed.
      const p2 = await preparePack(deps(), ctx);
      expect(p2.from).toBe(p1.to + 1);
      expect(await closePack(deps(), ctx, { packId: p2.id, lastUsed: null })).toEqual({ missing: [] });
      await expect(syncPack(deps(), ctx, { packId: p2.id, bills: [bill(p2, p2.from, [{ productId: product.id, size: SIZE, qty: 1 }])] })).rejects.toMatchObject({ code: "conflict" });
      const p3 = await preparePack(deps(), ctx);
      expect(p3.from).toBe(p2.to + 1);
      expect(await s.sales.byNumber(offlineNumber(p2, p2.from))).toBeNull();
      await closePack(deps(), ctx, { packId: p3.id, lastUsed: null });
      // The drawer now holds the float + the two offline cash bills: the blind count matches → closes.
      const sh = (await s.shifts.openFor(ctx.device.id))!;
      const expected = sh.floatTotal + sh.cashSales;
      const notes500 = Math.floor(expected / 50_000);
      const z = await closeShift(deps(), ctx, { counted: { notes: { "50000": notes500 }, coins: expected - notes500 * 50_000 } });
      expect(z.z.variance).toBe(0);
    });
  });
}
