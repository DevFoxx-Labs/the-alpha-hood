import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDevice, createPosStaff, enrolDevice, type PosAuthDeps, posContext, revokeDevice, setPin, signIn } from "@/lib/pos/auth";
import { attachToken } from "@/lib/pos/customers";
import { answerConsent, askConsent, cancelConsent, consentStatus, type DisplayDeps, displayFeed, displayFromCredential, enrolDisplay, listDisplays, pairDisplay, publishDisplay, revokeDisplay } from "@/lib/pos/display";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M7a: tablets as customer screens + consent on them (POS-DEV-05, POS-CUS-03) — memory + every configured database. */
const STORE = "QDS-01";
const meta = { ip: "198.51.100.7", userAgent: "tablet-test" };
const bag = { kind: "bag", lines: [{ title: "Hood Tee", size: "M", qty: 1, net: 99_900, mrp: 129_900 }], total: 99_900, savings: 30_000, customer: "Ravi" };

for (const target of testTargets()) {
  describe(`POS customer screens contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const pos = (): PosAuthDeps => ({ store: s.pos, locations: s.locations });
    const deps = (): DisplayDeps => ({ displays: s.displays, pos: pos(), customers: s.customers, ledger: s.ledger, loyalty: s.loyalty });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: { ...emptyDraft("store"), name: "Screen store", status: "active", address: { line1: "Shop 9, Glass Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    async function till(role: "store_lead" | "pos_cashier" = "store_lead") {
      const { pairingCode } = await createDevice(pos(), { storeCode: STORE, name: `Till ${Math.random().toString(36).slice(2, 6)}` });
      const { device, credential } = await enrolDevice(pos(), { code: pairingCode });
      const { staff, setupCode } = await createPosStaff(pos(), { name: `Lead ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode: STORE, role }] });
      await setPin(pos(), device, { staffId: staff.id, setupCode, pin: "739156" });
      const { token } = await signIn(pos(), device, { staffId: staff.id, pin: "739156" });
      return { device, ctx: await posContext(pos(), credential, token, "pos.lookup") };
    }
    async function tablet(ctx: Awaited<ReturnType<typeof till>>["ctx"]) {
      const { pairingCode } = await pairDisplay(deps(), ctx, { name: "Counter tablet" });
      const { display, credential } = await enrolDisplay(deps(), { code: pairingCode });
      return { display, credential };
    }
    const phone = () => `+9197${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

    it("pairing: code once, single use, 10 minutes, at most 2 per register; the credential only works while the register does", async () => {
      const a = await till();
      const { display, pairingCode } = await pairDisplay(deps(), a.ctx, { name: "Tab <b>" });
      expect(display.status).toBe("pending");
      expect(JSON.stringify(await listDisplays(deps(), a.ctx))).not.toContain(pairingCode);
      await expect(enrolDisplay(deps(), { code: "00000000" })).rejects.toMatchObject({ code: "invalid_code" });
      const late = new Date(Date.now() + 11 * 60_000);
      await expect(enrolDisplay(deps(), { code: pairingCode }, late)).rejects.toMatchObject({ code: "invalid_code" });
      const race = await Promise.allSettled([enrolDisplay(deps(), { code: pairingCode }), enrolDisplay(deps(), { code: pairingCode })]);
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const { credential } = (race.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ credential: string }>).value;
      expect((await displayFromCredential(deps(), credential)).name).toBe("Tab b");
      await expect(displayFromCredential(deps(), "nope")).rejects.toMatchObject({ code: "not_enrolled" });
      // Two screens max (active + unexpired pending).
      await pairDisplay(deps(), a.ctx, { name: null });
      await expect(pairDisplay(deps(), a.ctx, { name: null })).rejects.toMatchObject({ code: "conflict" });
      // Another register can't unpair it; this one can, and it stops at once.
      const b = await till();
      await expect(revokeDisplay(deps(), b.ctx, display.id)).rejects.toMatchObject({ status: 404 });
      await revokeDisplay(deps(), a.ctx, display.id);
      await expect(displayFromCredential(deps(), credential)).rejects.toMatchObject({ code: "not_enrolled" });
      // Revoking the register ends its screens too.
      const c = await till();
      const t = await tablet(c.ctx);
      await revokeDevice(pos(), c.device.id);
      await expect(displayFromCredential(deps(), t.credential)).rejects.toMatchObject({ code: "not_enrolled" });
      // Switched off → nothing works.
      vi.stubEnv("POS_ENABLED", "false");
      await expect(displayFromCredential(deps(), credential)).rejects.toMatchObject({ code: "pos_disabled" });
    });

    it("publish: only valid shapes, only to this register's screens; the feed sends the state only when it changed", async () => {
      const a = await till();
      const b = await till();
      const ta = await tablet(a.ctx);
      const tb = await tablet(b.ctx);
      await expect(publishDisplay(deps(), a.ctx, { kind: "bag", lines: "x" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(publishDisplay(deps(), a.ctx, { kind: "upi", amount: 100, qr: "https://evil.example", expiresAt: new Date().toISOString() })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(publishDisplay(deps(), a.ctx, { kind: "script", html: "<script>" })).rejects.toMatchObject({ code: "invalid_input" });
      expect(await publishDisplay(deps(), a.ctx, bag)).toEqual({ screens: 1 });
      const da = await displayFromCredential(deps(), ta.credential);
      const f1 = await displayFeed(deps(), da, "0");
      expect(f1.state).toEqual(bag);
      expect(JSON.stringify(f1)).not.toMatch(/customerId|credential|pairing/i);
      const f2 = await displayFeed(deps(), await displayFromCredential(deps(), ta.credential), String(f1.stateVersion));
      expect(f2.state).toBeUndefined();
      const fb = await displayFeed(deps(), await displayFromCredential(deps(), tb.credential), "0");
      expect(fb.state).toEqual({ kind: "idle" });
      // Parallel publishes all land (version retry), last one wins.
      await Promise.all([publishDisplay(deps(), a.ctx, { kind: "idle" }), publishDisplay(deps(), a.ctx, bag)]);
      expect((await displayFromCredential(deps(), ta.credential)).stateVersion).toBe(f1.stateVersion + 2);
    });

    it("POS-CUS-03: no paired screen → the question can't be asked", async () => {
      const a = await till("pos_cashier");
      const { customer } = await s.customers.findOrCreateByPhone(phone());
      await expect(askConsent(deps(), a.ctx, { customer: attachToken(customer.id, a.device.id) })).rejects.toMatchObject({ code: "not_ready" });
    });

    it("POS-CUS-03: the customer answers on the tablet; ledger rows source pos / customer_display; one answer only", async () => {
      const a = await till();
      const t = await tablet(a.ctx);
      const { customer } = await s.customers.findOrCreateByPhone(phone());
      await s.customers.setName(customer.id, "Ravi Kumar");
      await expect(askConsent(deps(), a.ctx, { customer: "forged.token" })).rejects.toMatchObject({ code: "invalid_input" });
      const other = await till();
      await expect(askConsent(deps(), a.ctx, { customer: attachToken(customer.id, other.device.id) })).rejects.toMatchObject({ code: "invalid_input" });

      const { askId } = await askConsent(deps(), a.ctx, { customer: attachToken(customer.id, a.device.id) });
      expect(await consentStatus(deps(), a.ctx, askId)).toEqual({ status: "pending" });
      await expect(consentStatus(deps(), other.ctx, askId)).rejects.toMatchObject({ status: 404 });
      const feed = await displayFeed(deps(), await displayFromCredential(deps(), t.credential), null);
      expect(feed.consent).toMatchObject({ id: askId, firstName: "Ravi" });
      expect(feed.consent!.purposes.every((p) => p.on === false)).toBe(true); // nothing pre-ticked
      expect(JSON.stringify(feed)).not.toContain(customer.id);
      expect(JSON.stringify(feed)).not.toContain(customer.phone!.slice(-6));

      const d = await displayFromCredential(deps(), t.credential);
      await expect(answerConsent(deps(), d, { askId, choices: { terms_privacy: false } }, meta)).rejects.toMatchObject({ code: "invalid_input" });
      await expect(answerConsent(deps(), d, { askId, choices: { marketing_sms: "yes" } }, meta)).rejects.toMatchObject({ code: "invalid_input" });
      await expect(answerConsent(deps(), d, { askId: "pca_00000000000000000000", choices: {} }, meta)).rejects.toMatchObject({ code: "conflict" });
      // Tapped twice at once → one answer.
      const race = await Promise.allSettled([
        answerConsent(deps(), d, { askId, choices: { marketing_whatsapp: true, marketing_sms: false, alpha_club: true } }, meta),
        answerConsent(deps(), d, { askId, choices: { marketing_whatsapp: true, marketing_sms: false, alpha_club: true } }, meta),
      ]);
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await consentStatus(deps(), a.ctx, askId)).toEqual({ status: "answered" });
      const rows = await s.ledger.listByUser(customer.id);
      expect(rows.map((r) => [r.purpose, r.status]).sort()).toEqual([
        ["alpha_club", "granted"],
        ["marketing_whatsapp", "granted"],
      ]);
      for (const r of rows) expect(r).toMatchObject({ source: "pos", method: "customer_display", ip_address: meta.ip, user_agent: meta.userAgent });
      expect(await s.loyalty.getMember(customer.id)).not.toBeNull();
      // The question is closed on the screen.
      expect((await displayFeed(deps(), await displayFromCredential(deps(), t.credential), null)).consent).toBeNull();

      // Asked again: current choices shown; switching WhatsApp off = withdrawn; the club can't be left here.
      const second = await askConsent(deps(), a.ctx, { customer: attachToken(customer.id, a.device.id) });
      const f2 = await displayFeed(deps(), await displayFromCredential(deps(), t.credential), null);
      expect(f2.consent!.purposes.find((p) => p.purpose === "marketing_whatsapp")!.on).toBe(true);
      await answerConsent(deps(), await displayFromCredential(deps(), t.credential), { askId: second.askId, choices: { marketing_whatsapp: false, alpha_club: false } }, meta);
      const after = await s.ledger.listByUser(customer.id);
      expect(after.at(-1)).toMatchObject({ purpose: "marketing_whatsapp", status: "withdrawn", method: "customer_display" });
      expect(await s.loyalty.getMember(customer.id)).not.toBeNull();

      // Cancelled and expired questions can't be answered.
      const third = await askConsent(deps(), a.ctx, { customer: attachToken(customer.id, a.device.id) });
      await cancelConsent(deps(), a.ctx, third.askId);
      expect(await consentStatus(deps(), a.ctx, third.askId)).toEqual({ status: "cancelled" });
      await expect(answerConsent(deps(), await displayFromCredential(deps(), t.credential), { askId: third.askId, choices: { marketing_sms: true } }, meta)).rejects.toMatchObject({ code: "conflict" });
      const fourth = await askConsent(deps(), a.ctx, { customer: attachToken(customer.id, a.device.id) });
      const later = new Date(Date.now() + 4 * 60_000);
      await expect(answerConsent(deps(), await displayFromCredential(deps(), t.credential), { askId: fourth.askId, choices: { marketing_sms: true } }, meta, later)).rejects.toMatchObject({ code: "conflict" });
      expect(await consentStatus(deps(), a.ctx, fourth.askId, later)).toEqual({ status: "expired" });
      expect((await s.ledger.listByUser(customer.id)).filter((r) => r.purpose === "marketing_sms")).toHaveLength(0);
    });
  });
}
