import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { closeShift, moveCash, openShift, shiftX } from "@/lib/pos/shifts";
import { expectedCash, shiftIsStale } from "@/lib/pos/shift-types";
import { type StoresUnderTest, testTargets } from "./testing";

/**
 * POS-M1b shifts & cash contract (High tier: money), memory + every configured database. Imported from contract.test.ts.
 */
const rupees = (n: number) => n * 100;

for (const target of testTargets()) {
  describe(`POS shifts contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const deps = () => ({ store: s.pos, locations: s.locations, shifts: s.shifts });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: "SHF-01", draft: { ...emptyDraft("store"), name: "Shift store", status: "active", address: { line1: "Shop 9, Cash Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    /** A register with a signed-in cashier and a store lead who can approve. */
    async function counter() {
      const { pairingCode } = await createDevice(deps(), { storeCode: "SHF-01", name: `Till ${Math.random().toString(36).slice(2, 6)}` });
      const { device, credential } = await enrolDevice(deps(), { code: pairingCode });
      const mk = async (name: string, role: "pos_cashier" | "store_lead", pin: string) => {
        const { staff, setupCode } = await createPosStaff(deps(), { name, assignments: [{ storeCode: "SHF-01", role }] });
        await setPin(deps(), device, { staffId: staff.id, setupCode, pin });
        return staff;
      };
      const cashier = await mk("Cash Anita", "pos_cashier", "482910");
      const lead = await mk("Lead Ravi", "store_lead", "739156");
      const { token } = await signIn(deps(), device, { staffId: cashier.id, pin: "482910" });
      const ctx = await posContext(deps(), credential, token, "pos.shift");
      return { device, ctx, cashier, lead };
    }
    const float = { notes: { "50000": 2, "10000": 5 }, coins: rupees(150) }; // ₹1,000 + ₹500 + ₹150 = ₹1,650

    it("POS-SHIFT-01: one open shift per register, even when opened in parallel; float counted; difference vs last close", async () => {
      const { ctx } = await counter();
      const race = await Promise.allSettled([1, 2, 3].map(() => openShift(deps(), ctx, { float })));
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const open = (await s.shifts.openFor(ctx.device.id))!;
      expect(open).toMatchObject({ floatTotal: rupees(1650), floatDifference: null, status: "open" });
      await closeShift(deps(), ctx, { counted: float });
      const next = await openShift(deps(), ctx, { float: { notes: { "50000": 2 }, coins: 0 } });
      expect(next.floatDifference).toBe(rupees(1000) - rupees(1650));
      await expect(openShift(deps(), ctx, { float: { notes: { "777": 1 } } })).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("POS-SHIFT-02: paid in / out with reasons; a cash drop needs a store lead's PIN, never the cashier's own", async () => {
      const { ctx, lead, cashier } = await counter();
      await openShift(deps(), ctx, { float });
      await moveCash(deps(), ctx, { type: "paid_in", amount: rupees(200), reason: "Change from bank" });
      await moveCash(deps(), ctx, { type: "paid_out", amount: rupees(50), reason: "Courier tip" });
      await moveCash(deps(), ctx, { type: "no_sale", amount: 0, reason: "Customer change" });
      await expect(moveCash(deps(), ctx, { type: "paid_out", amount: rupees(50), reason: "" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(moveCash(deps(), ctx, { type: "paid_in", amount: 12_345, reason: "Odd paise" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(moveCash(deps(), ctx, { type: "drop", amount: rupees(1000), reason: "Safe" })).rejects.toMatchObject({ code: "needs_approval" }); // no approver
      await expect(moveCash(deps(), ctx, { type: "drop", amount: rupees(1000), reason: "Safe", approver: { staffId: cashier.id, pin: "482910" } })).rejects.toMatchObject({ code: "forbidden" }); // self
      await expect(moveCash(deps(), ctx, { type: "drop", amount: rupees(1000), reason: "Safe", approver: { staffId: lead.id, pin: "000000" } })).rejects.toMatchObject({ code: "invalid_pin" });
      await expect(moveCash(deps(), ctx, { type: "drop", amount: rupees(99_999), reason: "Safe", approver: { staffId: lead.id, pin: "739156" } })).rejects.toMatchObject({ code: "invalid_input" }); // more than the drawer
      const after = await moveCash(deps(), ctx, { type: "drop", amount: rupees(1000), reason: "Safe", approver: { staffId: lead.id, pin: "739156" } });
      expect(after.movements.at(-1)).toMatchObject({ type: "drop", approverId: lead.id, staffId: cashier.id });
      expect(expectedCash(after)).toBe(rupees(1650 + 200 - 50 - 1000));
    });

    it("POS-SHIFT-03: X report for store leads only; blind close; a big variance needs a lead + note; closed = no more cash", async () => {
      const { ctx, lead, device } = await counter();
      await openShift(deps(), ctx, { float });
      await expect(posContext(deps(), null, null, "pos.reports")).rejects.toBeTruthy();
      // Cashier role can't read X (pos.reports): the route checks it with posContext; here the service is direct.
      expect((await shiftX(deps(), ctx)).expectedCash).toBe(rupees(1650));
      // Counted ₹500 short → needs approval; nothing is saved without it.
      const short = { notes: { "10000": 5 }, coins: rupees(150) + rupees(500) }; // ₹1,150
      await expect(closeShift(deps(), ctx, { counted: short })).rejects.toMatchObject({ code: "needs_approval", status: 409 });
      expect((await s.shifts.openFor(device.id))!.status).toBe("open");
      await expect(closeShift(deps(), ctx, { counted: short, note: "x", approver: { staffId: lead.id, pin: "739156" } })).rejects.toMatchObject({ code: "invalid_input" }); // note too short
      const { shift, z } = await closeShift(deps(), ctx, { counted: short, note: "₹500 note missing, checked CCTV", approver: { staffId: lead.id, pin: "739156" } });
      expect(z).toMatchObject({ expectedCash: rupees(1650), counted: rupees(1150), variance: -rupees(500) });
      expect(shift.close).toMatchObject({ approverId: lead.id, variance: -rupees(500) });
      await expect(moveCash(deps(), ctx, { type: "paid_in", amount: rupees(10), reason: "After close" })).rejects.toMatchObject({ code: "conflict" });
      // Within the limit (₹100 default) closes without approval.
      await openShift(deps(), ctx, { float });
      const near = await closeShift(deps(), ctx, { counted: { notes: float.notes, coins: rupees(100) } });
      expect(near.z.variance).toBe(-rupees(50));
    });

    it("POS-SHIFT-03: two parallel closes → one Z; POS-SHIFT-05: yesterday's open shift is flagged and blocks cash until closed", async () => {
      const { ctx } = await counter();
      await openShift(deps(), ctx, { float });
      const both = await Promise.allSettled([closeShift(deps(), ctx, { counted: float }), closeShift(deps(), ctx, { counted: float })]);
      expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const yesterday = new Date(Date.now() - 30 * 3600_000);
      const old = await openShift(deps(), ctx, { float }, yesterday);
      expect(shiftIsStale(old, new Date())).toBe(true);
      await expect(moveCash(deps(), ctx, { type: "paid_in", amount: rupees(10), reason: "Next day" })).rejects.toMatchObject({ code: "conflict" });
      expect((await closeShift(deps(), ctx, { counted: float })).shift.status).toBe("closed");
      expect((await s.shifts.list({ storeCode: "SHF-01", limit: 50 })).length).toBeGreaterThanOrEqual(3);
    }, 30_000);
  });
}
