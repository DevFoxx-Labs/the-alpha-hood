import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { formatGiftCode } from "@/lib/giftcards/store";
import { readLegalConfig } from "@/lib/legal/config";
import { sumCoins } from "@/lib/loyalty/service";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import type { SmsAdapter } from "@/lib/notify/sms";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { attachToken } from "@/lib/pos/customers";
import { completeSale, quoteBag, type SaleDeps, voidSale } from "@/lib/pos/sale";
import { openShift } from "@/lib/pos/shifts";
import { spendToken, startSpend, verifySpend } from "@/lib/pos/wallet";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M2c: Hood Coins, store credit and gift cards at the counter (POS-PAY-05, POS-CUS-04, LOY-01) — memory + every database. */
const STORE = "QWL-01";
const legal = readLegalConfig({ LEGAL_ENTITY_NAME: "Test Apparel Pvt Ltd", LEGAL_REGISTERED_ADDRESS: "1 Test Road, Pune 411001" });
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 1 && p.price <= p.mrp && p.price >= 100_000 && p.price < 2_000_00)!;
const SIZE = product.sizes[0].label;
const lines = [{ productId: product.id, size: SIZE, qty: 1 }];
let n = 0;
const key = () => `m2c-sale-key-${String(++n).padStart(6, "0")}-${Math.random().toString(36).slice(2, 8)}`;
const past = new Date(Date.now() - 400 * 86_400_000);

for (const target of testTargets()) {
  describe(`POS wallet contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    let lastCode = "";
    const sms = { name: "test", sendOtp: async (_p: string, code: string) => ((lastCode = code), {}), supports: () => false, send: async () => ({ providerId: "x" }) } as SmsAdapter;
    const wallet = () => ({ loyalty: s.loyalty, credit: s.credit, giftCards: s.giftCards, otp: s.otp, sms });
    const deps = (): SaleDeps => ({ store: s.pos, locations: s.locations, shifts: s.shifts, sales: s.sales, commerce: s.commerce, stock: s.stock, customers: s.customers, legal, wallet: wallet() });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      await createLocation(s.locations, { code: STORE, draft: { ...emptyDraft("store"), name: "Wallet store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 7, Wallet Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
      await s.stock.apply("m2c-receive-qwl-01", [{ locationCode: STORE, productId: product.id, size: SIZE, delta: 40, reason: "receive" }], { actor: null, note: "test" });
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    async function setup() {
      const { pairingCode } = await createDevice(deps(), { storeCode: STORE, name: `Till ${Math.random().toString(36).slice(2, 6)}` });
      const { device, credential } = await enrolDevice(deps(), { code: pairingCode });
      const mk = async (role: "pos_cashier" | "store_lead", pin: string) => {
        const { staff, setupCode } = await createPosStaff(deps(), { name: `${role} ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode: STORE, role }] });
        await setPin(deps(), device, { staffId: staff.id, setupCode, pin });
        return staff;
      };
      await mk("pos_cashier", "482910");
      const lead = await mk("store_lead", "739156");
      const ctx = await posContext(deps(), credential, (await signIn(deps(), device, { staffId: lead.id, pin: "739156" })).token, "pos.tender");
      await openShift(deps(), ctx, { float: { notes: { "50000": 1 } } });
      // A member with 500 available coins and ₹800 store credit.
      const phone = `+9196${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
      const { customer } = await s.customers.findOrCreateByPhone(phone);
      await s.loyalty.join(customer.id);
      await s.loyalty.addCoins({ customerId: customer.id, coins: 500, kind: "adjustment", reference: `m2c-seed-${customer.id}`, availableAt: past.toISOString(), expiresAt: null });
      await s.credit.add({ customerId: customer.id, amount: 80_000, reason: "adjustment", reference: `m2c-credit-${customer.id}` });
      return { device, ctx, customer, attach: attachToken(customer.id, device.id) };
    }
    const coinsOf = async (id: string) => sumCoins(await s.loyalty.coins(id)).available;

    it("POS-CUS-04: spending needs the customer's own code for THIS bill; the token can't move to another bill or customer", async () => {
      const { ctx, customer, attach, device } = await setup();
      const k = key();
      const tenders = [{ type: "coins", coins: 100 }, { type: "cash", tendered: 500_000 }];
      await expect(completeSale(deps(), ctx, { key: k, lines, tenders, customer: attach })).rejects.toMatchObject({ code: "needs_approval" });
      await expect(completeSale(deps(), ctx, { key: k, lines, tenders, customer: attach, spendToken: spendToken(customer.id, device.id, "other-sale-key-0000000001") })).rejects.toMatchObject({ code: "needs_approval" });
      await expect(completeSale(deps(), ctx, { key: k, lines, tenders, customer: attach, spendToken: spendToken("someone-else", device.id, k) })).rejects.toMatchObject({ code: "needs_approval" });
      const sent = await startSpend({ ...wallet(), customers: s.customers }, ctx, { customer: attach }, Date.now() + 60_000);
      expect(sent.maskedPhone).toMatch(/XXXXXX/);
      const { spendToken: token } = await verifySpend({ ...wallet(), customers: s.customers }, ctx, { customer: attach, challengeId: sent.challengeId, code: lastCode, key: k }, new Date(Date.now() + 60_000));
      expect(await coinsOf(customer.id)).toBe(500);
      const { sale } = await completeSale(deps(), ctx, { key: k, lines, tenders, customer: attach, spendToken: token });
      expect(sale.tenders.find((t) => t.type === "coins")).toMatchObject({ coins: 100, amount: 10_000 });
      expect(await coinsOf(customer.id)).toBe(400);
      // GST stays on the full bill (coins are a payment, not a discount).
      expect(sale.totals.taxable + sale.totals.cgst + sale.totals.sgst).toBe(sale.totals.total);
      // A retry of the same key: same bill, coins taken once.
      expect((await completeSale(deps(), ctx, { key: k, lines, tenders, customer: attach, spendToken: token })).replay).toBe(true);
      expect(await coinsOf(customer.id)).toBe(400);
    });

    it("limits: coins only for members and at most 20% of the items; credit up to the balance; earn on the paid part; void puts it all back", async () => {
      const { ctx, customer, attach, device } = await setup();
      const total = (await quoteBag(deps(), ctx, { lines })).totals.total;
      const max = Math.floor((total * 20) / 100 / 100);
      const k1 = key();
      await expect(completeSale(deps(), ctx, { key: k1, lines, tenders: [{ type: "coins", coins: max + 1 }, { type: "cash", tendered: 500_000 }], customer: attach, spendToken: spendToken(customer.id, device.id, k1) })).rejects.toMatchObject({ code: "invalid_input" });
      const k2 = key();
      await expect(completeSale(deps(), ctx, { key: k2, lines, tenders: [{ type: "store_credit", amount: 90_000 }, { type: "cash", tendered: 500_000 }], customer: attach, spendToken: spendToken(customer.id, device.id, k2) })).rejects.toMatchObject({ code: "invalid_input" });
      const k3 = key();
      const { sale } = await completeSale(deps(), ctx, { key: k3, lines, tenders: [{ type: "coins", coins: 50 }, { type: "store_credit", amount: 30_000 }, { type: "cash", tendered: 500_000 }], customer: attach, spendToken: spendToken(customer.id, device.id, k3) });
      expect(await s.credit.balance(customer.id)).toBe(50_000);
      const earn = await s.loyalty.entry(`earn:${sale.id}`);
      expect(earn!.coins).toBe(Math.floor(((total - 5_000) / 100) * 0.05)); // member 5% of what was paid, not of the coins
      expect(Date.parse(earn!.availableAt)).toBeGreaterThan(Date.now() + 29 * 86_400_000); // pending for the return window
      await voidSale(deps(), ctx, { id: sale.id, reason: "Wrong size" });
      expect(await s.credit.balance(customer.id)).toBe(80_000);
      expect(await coinsOf(customer.id)).toBe(500);
      expect(sumCoins(await s.loyalty.coins(customer.id)).pending).toBe(0); // the earn was taken back
    });

    it("gift cards: the code is the proof (hash stored, last 4 printed); wrong / short balance refused alike; void refunds the card", async () => {
      const { ctx } = await setup();
      const { code, card } = await s.giftCards.issue({ amount: 100_000, issuedBy: "test", note: "m2c" });
      const total = (await quoteBag(deps(), ctx, { lines })).totals.total;
      const use = Math.min(100_000, total);
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "gift_card", code: "AAAAAAAAAAAAAAAA", amount: use }, ...(use < total ? [{ type: "cash", tendered: 500_000 }] : [])] })).rejects.toMatchObject({ code: "invalid_code" });
      await expect(completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "gift_card", code, amount: 100_100 }, { type: "cash", tendered: 500_000 }] })).rejects.toMatchObject({ code: "invalid_code" });
      const { sale } = await completeSale(deps(), ctx, { key: key(), lines, tenders: [{ type: "gift_card", code: formatGiftCode(code), amount: use }, ...(use < total ? [{ type: "cash", tendered: 500_000 }] : [])] });
      const t = sale.tenders.find((x) => x.type === "gift_card")!;
      expect(t).toMatchObject({ amount: use, last4: card.last4, hash: card.hash });
      expect(JSON.stringify(sale)).not.toContain(code);
      expect(await s.giftCards.balance(card.hash)).toBe(100_000 - use);
      await voidSale(deps(), ctx, { id: sale.id, reason: "Changed mind" });
      expect(await s.giftCards.balance(card.hash)).toBe(100_000);
    });

    it("two bills racing for the same store credit: only what the balance covers goes through", async () => {
      const { ctx, customer, attach, device } = await setup();
      const run = async () => {
        const k = key();
        return completeSale(deps(), ctx, { key: k, lines, tenders: [{ type: "store_credit", amount: 60_000 }, { type: "cash", tendered: 500_000 }], customer: attach, spendToken: spendToken(customer.id, device.id, k) });
      };
      const r = await Promise.allSettled([run(), run()]);
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect(await s.credit.balance(customer.id)).toBe(20_000);
    }, 30_000);
  });
}
