import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { changePosStaff, createDevice, createPosStaff, deviceFromCredential, enrolDevice, newPairingCode, posContext, revokeDevice, setPin, signIn, signOut, staffForDevice } from "@/lib/pos/auth";
import { pinProblem } from "@/lib/pos/auth-types";
import { type StoresUnderTest, testTargets } from "./testing";

/**
 * POS-M1a sign-in contract (High tier), on memory + every configured database. Imported from contract.test.ts.
 * Covers: device enrolment (single use, expiry), two factors, store scope, PIN policy, lockout under parallel
 * guesses, sessions ending on disable / store change / revoke / idle, and the kill switch.
 */
const store = (code: string, sells = true) => ({
  code,
  draft: { ...emptyDraft("store"), name: `POS ${code}`, status: "active", address: { line1: "Shop 7, POS Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" }, capabilities: { sellsInStore: sells, fulfilsOnline: false, clickAndCollect: false, acceptsReturns: true } },
});

for (const target of testTargets()) {
  describe(`POS sign-in contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const deps = () => ({ store: s.pos, locations: s.locations });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, store("PSA-01"));
      await createLocation(s.locations, store("PSB-01"));
      await createLocation(s.locations, store("PSC-01", false));
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    /** An enrolled register at a store + a person with a PIN there. */
    async function ready(storeCode = "PSA-01", role: "pos_cashier" | "store_lead" = "pos_cashier", pin = "482910") {
      const { pairingCode } = await createDevice(deps(), { storeCode, name: "Counter 1" });
      const { device, credential } = await enrolDevice(deps(), { code: pairingCode });
      const { staff, setupCode } = await createPosStaff(deps(), { name: "Anita", assignments: [{ storeCode, role }] });
      await setPin(deps(), device, { staffId: staff.id, setupCode, pin });
      return { device, credential, staff, pin };
    }

    it("POS-DEV-07: a pairing code works once and only for 10 minutes; warehouses and non-selling stores can't have registers", async () => {
      const { pairingCode } = await createDevice(deps(), { storeCode: "psa-01", name: "Counter 1" });
      const race = await Promise.allSettled([1, 2, 3].map(() => enrolDevice(deps(), { code: pairingCode })));
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const late = await createDevice(deps(), { storeCode: "PSA-01", name: "Counter 2" }, new Date(Date.now() - 11 * 60_000));
      await expect(enrolDevice(deps(), { code: late.pairingCode })).rejects.toMatchObject({ code: "invalid_code" });
      await expect(createDevice(deps(), { storeCode: "WH-01", name: "x" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(createDevice(deps(), { storeCode: "PSC-01", name: "x" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(enrolDevice(deps(), { code: "12345678" })).rejects.toMatchObject({ code: "invalid_code" });
    });

    it("POS-AUTH-01: device + PIN; a PIN never works on another store's register; same error for unknown people", async () => {
      const a = await ready();
      const { token } = await signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin });
      const ctx = await posContext(deps(), a.credential, token, "pos.tender");
      expect(ctx).toMatchObject({ storeCode: "PSA-01", staff: { id: a.staff.id } });
      await expect(posContext(deps(), null, token, "pos.lookup")).rejects.toMatchObject({ status: 401 });
      await expect(posContext(deps(), a.credential, "forged-token", "pos.lookup")).rejects.toMatchObject({ status: 401 });
      // Role scope: a cashier can't approve.
      await expect(posContext(deps(), a.credential, token, "pos.approve")).rejects.toMatchObject({ status: 403 });
      // Store B's register refuses Anita (assigned to A only) — the same answer as an unknown id.
      const { pairingCode } = await createDevice(deps(), { storeCode: "PSB-01", name: "B1" });
      const b = await enrolDevice(deps(), { code: pairingCode });
      await expect(signIn(deps(), b.device, { staffId: a.staff.id, pin: a.pin })).rejects.toMatchObject({ code: "invalid_pin" });
      await expect(signIn(deps(), b.device, { staffId: "pst_00000000000000000000", pin: a.pin })).rejects.toMatchObject({ code: "invalid_pin" });
      // A session from A's register can't be used on B's register — and trying ends it (a token used elsewhere is stolen).
      await expect(posContext(deps(), b.credential, token, "pos.lookup")).rejects.toMatchObject({ status: 401 });
      await expect(posContext(deps(), a.credential, token, "pos.lookup")).rejects.toMatchObject({ status: 401 });
      expect((await staffForDevice(deps(), b.device)).some((x) => x.id === a.staff.id)).toBe(false);
    });

    it("POS-AUTH-02: PIN policy; the setup code works once; 5 wrong PINs lock even when guessed in parallel", async () => {
      for (const bad of ["111111", "123456", "654321", "121212", "123123", "199001", "12345", "abcdef"]) expect(pinProblem(bad), bad).not.toBeNull();
      expect(pinProblem("482910")).toBeNull();
      const a = await ready("PSA-01", "pos_cashier", "730518");
      // The setup code was used: it can't set a PIN again.
      await expect(setPin(deps(), a.device, { staffId: a.staff.id, setupCode: "00000000", pin: "394817" })).rejects.toMatchObject({ code: "invalid_code" });
      const guesses = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => signIn(deps(), a.device, { staffId: a.staff.id, pin: String(100000 + i * 7919) })));
      expect(guesses.every((g) => g.status === "rejected")).toBe(true);
      const after = (await s.pos.getStaff(a.staff.id))!;
      expect(after.failedPins).toBeGreaterThanOrEqual(5);
      expect(after.lockedAt).not.toBeNull();
      await expect(signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin })).rejects.toMatchObject({ code: "locked" }); // even the right PIN
      await changePosStaff(deps(), a.staff.id, { action: "unlock" });
      expect((await signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin })).token).toBeTruthy();
    }, 120_000);

    it("POS-AUTH-05: disable, store change, PIN reset and register revoke end sessions at once", async () => {
      const a = await ready();
      const t1 = (await signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin })).token;
      await changePosStaff(deps(), a.staff.id, { action: "assign", assignments: [{ storeCode: "PSB-01", role: "pos_cashier" }] });
      await expect(posContext(deps(), a.credential, t1, "pos.lookup")).rejects.toMatchObject({ status: 401 });
      await changePosStaff(deps(), a.staff.id, { action: "assign", assignments: [{ storeCode: "PSA-01", role: "pos_cashier" }] });
      const t2 = (await signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin })).token;
      await changePosStaff(deps(), a.staff.id, { action: "disable" });
      await expect(posContext(deps(), a.credential, t2, "pos.lookup")).rejects.toMatchObject({ status: 401 });
      await expect(signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin })).rejects.toMatchObject({ code: "invalid_pin" });
      await changePosStaff(deps(), a.staff.id, { action: "enable" });
      const t3 = (await signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin })).token;
      await revokeDevice(deps(), a.device.id);
      await expect(posContext(deps(), a.credential, t3, "pos.lookup")).rejects.toMatchObject({ code: "not_enrolled" });
      await expect(deviceFromCredential(deps(), a.credential)).rejects.toMatchObject({ status: 401 });
      // Re-enrol with a new code → a new credential; the old one stays dead.
      const again = await newPairingCode(deps(), a.device.id);
      const re = await enrolDevice(deps(), { code: again.pairingCode });
      expect(re.credential).not.toBe(a.credential);
      await expect(deviceFromCredential(deps(), a.credential)).rejects.toMatchObject({ status: 401 });
    }, 120_000);

    it("POS-AUTH-03 / NFR-03: idle sessions expire; sign out; PIN reset needs a new setup code; kill switch closes everything", async () => {
      const a = await ready();
      const t0 = new Date();
      const { token } = await signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin }, t0);
      await expect(posContext(deps(), a.credential, token, "pos.lookup", new Date(t0.getTime() + 16 * 60_000))).rejects.toMatchObject({ status: 401 });
      const t = (await signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin })).token;
      await signOut(deps(), t);
      await expect(posContext(deps(), a.credential, t, "pos.lookup")).rejects.toMatchObject({ status: 401 });
      const { setupCode } = await changePosStaff(deps(), a.staff.id, { action: "reset_pin" });
      expect(setupCode).toMatch(/^\d{8}$/);
      await expect(signIn(deps(), a.device, { staffId: a.staff.id, pin: a.pin })).rejects.toMatchObject({ code: "invalid_pin" });
      vi.stubEnv("POS_ENABLED", "false");
      await expect(deviceFromCredential(deps(), a.credential)).rejects.toMatchObject({ code: "pos_disabled" });
      vi.unstubAllEnvs();
    }, 120_000);
  });
}
