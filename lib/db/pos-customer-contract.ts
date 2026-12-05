import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyOtp } from "@/lib/auth/otp";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { readLegalConfig } from "@/lib/legal/config";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import type { SmsAdapter } from "@/lib/notify/sms";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { attachedCustomer, attachToken, gstinCheckChar, maskMobile, readAttachToken, startAttach, validGstin, verifyAttach } from "@/lib/pos/customers";
import { completeSale, type SaleDeps } from "@/lib/pos/sale";
import { openShift } from "@/lib/pos/shifts";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M2a customers at the counter (POS-CUS-01/02/05, DPDP ledger `source: pos`) — memory + every configured database. */
const STORE = "QCU-01";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 1 && p.price <= p.mrp && p.price < 2_000_00)!;
const SIZE = product.sizes[0].label;
const lines = [{ productId: product.id, size: SIZE, qty: 1 }];
const meta = { ip: "203.0.113.9", userAgent: "register-test" };
const gstin = (first14: string) => `${first14}${gstinCheckChar(first14)}`;
let n = 0;
const key = () => `m2a-sale-key-${String(++n).padStart(6, "0")}-${Math.random().toString(36).slice(2, 8)}`;

for (const target of testTargets()) {
  describe(`POS customers contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    let lastCode = "";
    const sms = { name: "test", sendOtp: async (_p: string, code: string) => ((lastCode = code), {}), supports: () => false, send: async () => ({ providerId: "x" }) } as SmsAdapter;
    const cdeps = () => ({ customers: s.customers, ledger: s.ledger, otp: s.otp, sms });
    const deps = (): SaleDeps => ({ store: s.pos, locations: s.locations, shifts: s.shifts, sales: s.sales, commerce: s.commerce, stock: s.stock, customers: s.customers, legal });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: { ...emptyDraft("store"), name: "Customer store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 5, Club Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
      await s.stock.apply("m2a-receive-qcu-01", [{ locationCode: STORE, productId: product.id, size: SIZE, delta: 20, reason: "receive" }], { actor: null, note: "test" });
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
      const { staff, setupCode } = await createPosStaff(deps(), { name: "Counter Kiran", assignments: [{ storeCode: STORE, role: "pos_cashier" }] });
      await setPin(deps(), device, { staffId: staff.id, setupCode, pin: "482910" });
      const { token } = await signIn(deps(), device, { staffId: staff.id, pin: "482910" });
      return { device, ctx: await posContext(deps(), credential, token, "pos.customer") };
    }
    const phone = () => `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
    let clock = Date.now();
    const tick = () => (clock += 40_000); // past the 30 s resend cooldown

    it("POS-CUS-02: a new number becomes an account only with the customer's own code; ledger row source pos / counter_otp", async () => {
      const { ctx } = await till();
      await expect(startAttach(cdeps(), ctx, { phone: "12345" })).rejects.toMatchObject({ code: "invalid_input" });
      const p = phone();
      const sent = await startAttach(cdeps(), ctx, { phone: p }, tick());
      expect(sent.maskedPhone).toBe(maskMobile(p));
      expect(JSON.stringify(sent)).not.toContain(p.slice(3));
      await expect(verifyAttach(cdeps(), ctx, { challengeId: sent.challengeId, code: lastCode === "000000" ? "111111" : "000000" }, meta, new Date(clock))).rejects.toMatchObject({ code: "invalid_code" });
      const r = await verifyAttach(cdeps(), ctx, { challengeId: sent.challengeId, code: lastCode, name: "Ravi Kumar <b>" }, meta, new Date(clock));
      expect(r.customer).toMatchObject({ firstName: "Ravi", isNew: true, maskedPhone: maskMobile(p) });
      const c = (await s.customers.findByPhone(p))!;
      expect(c.name).toBe("Ravi Kumar b");
      const rows = await s.ledger.listByUser(c.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ purpose: "terms_privacy", status: "granted", source: "pos", method: "counter_otp", ip_address: meta.ip });
      expect(rows[0].notice_version).toMatch(/terms@.+;privacy@\d{4}-\d{2}-\d{2}/);
      // An existing customer: attached, no second consent row, the name isn't overwritten.
      const again = await startAttach(cdeps(), ctx, { phone: p }, tick());
      const r2 = await verifyAttach(cdeps(), ctx, { challengeId: again.challengeId, code: lastCode, name: "Someone Else" }, meta, new Date(clock));
      expect(r2.customer.isNew).toBe(false);
      expect((await s.customers.get(c.id))!.name).toBe("Ravi Kumar b");
      expect(await s.ledger.listByUser(c.id)).toHaveLength(1);
      // A counter code never works for the web sign-in (different purpose in the hash).
      const third = await startAttach(cdeps(), ctx, { phone: p }, tick());
      await expect(verifyOtp(third.challengeId, lastCode, { store: s.otp, now: clock })).rejects.toBeTruthy();
    });

    it("POS-CUS-01: the attach token is bound to the register, expires, and can't be forged", async () => {
      const a = await till();
      const b = await till();
      const p = phone();
      const sent = await startAttach(cdeps(), a.ctx, { phone: p }, tick());
      const { token } = await verifyAttach(cdeps(), a.ctx, { challengeId: sent.challengeId, code: lastCode }, meta, new Date(clock));
      const id = readAttachToken(token, a.device.id, new Date(clock))!;
      expect(id).toBeTruthy();
      expect(readAttachToken(token, b.device.id, new Date(clock))).toBeNull();
      expect(readAttachToken(token, a.device.id, new Date(clock + 31 * 60_000))).toBeNull();
      const [payload] = token.split(".");
      const forged = `${Buffer.from(JSON.stringify({ c: "someone-else", d: a.device.id, e: clock + 60_000 })).toString("base64url")}.${token.split(".")[1]}`;
      expect(readAttachToken(forged, a.device.id, new Date(clock))).toBeNull();
      expect(readAttachToken(`${payload}.00`, a.device.id, new Date(clock))).toBeNull();
      expect(await attachedCustomer({ customers: s.customers }, a.device.id, attachToken("no-such-customer", a.device.id, new Date(clock)), new Date(clock))).toBeNull();
    });

    it("POS-CUS-01/05: the bill carries the customer (masked) and a B2B buyer; listed per customer; erasure unlinks", async () => {
      const { ctx } = await till();
      const sell = await posContext(deps(), null, null, "pos.tender").catch(() => null);
      expect(sell).toBeNull();
      await openShift(deps(), ctx, { float: { notes: { "50000": 1 } } });
      const p = phone();
      const sent = await startAttach(cdeps(), ctx, { phone: p }, tick());
      const { token } = await verifyAttach(cdeps(), ctx, { challengeId: sent.challengeId, code: lastCode }, meta, new Date(clock));
      const buyerGstin = gstin("27AAPFU0939F1Z");
      expect(validGstin(buyerGstin)).toBe(true);
      const now = new Date(clock);
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "cash", tendered: 500_000 }], customer: "bogus.token" }, now)).rejects.toMatchObject({ code: "invalid_input" });
      const bad = `${buyerGstin.slice(0, 14)}${buyerGstin[14] === "A" ? "B" : "A"}`;
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "cash", tendered: 500_000 }], buyer: { gstin: bad, legalName: "Uniform Co", address: "Plot 1, MIDC, Pune" } }, now)).rejects.toMatchObject({ code: "invalid_input" });
      const { sale } = await completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "cash", tendered: 500_000 }], customer: token, buyer: { gstin: buyerGstin.toLowerCase(), legalName: "Uniform Co", address: "Plot 1, MIDC, Pune" } }, now);
      const c = (await s.customers.findByPhone(p))!;
      expect(sale.customer).toEqual({ id: c.id, firstName: null, maskedPhone: maskMobile(p) });
      expect(sale.buyer).toEqual({ gstin: buyerGstin, legalName: "Uniform Co", address: "Plot 1, MIDC, Pune", state: "Maharashtra" });
      expect(JSON.stringify(sale)).not.toContain(p.slice(3));
      expect((await s.sales.list({ customerId: c.id })).map((x) => x.id)).toEqual([sale.id]);
      expect(await s.sales.forgetCustomer(c.id)).toBe(1);
      expect(await s.sales.list({ customerId: c.id })).toEqual([]);
      expect((await s.sales.get(sale.id))!).toMatchObject({ number: sale.number, customer: null, buyer: { gstin: buyerGstin } });
    });
  });
}
