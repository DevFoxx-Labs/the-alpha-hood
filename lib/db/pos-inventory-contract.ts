import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { normaliseSize } from "@/lib/codes/format";
import { codeIndexFor } from "@/lib/codes/resolve";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { createDevice, createPosStaff, enrolDevice, posContext, setPin, signIn } from "@/lib/pos/auth";
import { cancelStockRequest, type InventoryDeps, lowStockHere, postStoreCount, previewStoreCount, receiveStock, requestStock, sendStock, storeStockChange, storeTransfers } from "@/lib/pos/inventory";
import { type StoresUnderTest, testTargets } from "./testing";

/** POS-M4 store inventory at the register (POS-STK-03…05/07) — memory + every configured database. */
const A = "QIA-01";
const B = "QIB-02";
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 2 && p.sku)!;
const [S1, S2] = product.sizes.map((s) => s.label);
const tag = (size: string) => `${product.sku}-${normaliseSize(size)}`;
const uuid = () => crypto.randomUUID();

for (const target of testTargets()) {
  describe(`POS inventory contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    const deps = (): InventoryDeps => ({ commerce: s.commerce, locations: s.locations, transfers: s.transfers, ledger: s.stock, index: codeIndexFor(null, s.commerce), sales: s.sales });
    const auth = () => ({ store: s.pos, locations: s.locations });
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      for (const code of [A, B]) await createLocation(s.locations, { code, draft: { ...emptyDraft("store"), name: `Inventory ${code}`, status: "active", address: { line1: "Shop 2, Stock Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
      await s.stock.apply("m4-seed-qib-02", [{ locationCode: B, productId: product.id, size: S1, delta: 5, reason: "receive" }], { actor: null, note: "seed" });
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    beforeEach(() => {
      vi.stubEnv("POS_ENABLED", "true");
    });

    async function lead(store: string) {
      const { pairingCode } = await createDevice(auth(), { storeCode: store, name: `Till ${Math.random().toString(36).slice(2, 6)}` });
      const { device, credential } = await enrolDevice(auth(), { code: pairingCode });
      const mk = async (role: "pos_cashier" | "store_lead", pin: string) => {
        const { staff, setupCode } = await createPosStaff(auth(), { name: `${role} ${Math.random().toString(36).slice(2, 6)}`, assignments: [{ storeCode: store, role }] });
        await setPin(auth(), device, { staffId: staff.id, setupCode, pin });
        return (await signIn(auth(), device, { staffId: staff.id, pin })).token;
      };
      const leadToken = await mk("store_lead", "739156");
      const cashierToken = await mk("pos_cashier", "482910");
      return { ctx: await posContext(auth(), credential, leadToken, "pos.stock"), cashier: () => posContext(auth(), credential, cashierToken, "pos.stock") };
    }
    const onHand = async (store: string, size: string) => (await s.stock.levels({ locationCodes: [store], productIds: [product.id] })).find((l) => l.size === size)?.onHand ?? 0;

    it("only store leads; store B sends to store A by scan, A receives by scan; each sees only its own transfers", async () => {
      const a = await lead(A);
      const b = await lead(B);
      await expect(a.cashier()).rejects.toMatchObject({ code: "forbidden" });
      // A asks B for 2 of S1.
      const t = await requestStock(deps(), a.ctx, { fromCode: B, lines: [{ productId: product.id, size: S1, qty: 2 }], note: "Weekend" });
      expect(t).toMatchObject({ fromCode: B, toCode: A, status: "requested" });
      await expect(requestStock(deps(), a.ctx, { fromCode: A, lines: [{ productId: product.id, size: S1, qty: 1 }], note: "" })).rejects.toMatchObject({ code: "invalid_input" });
      // A can't send B's parcel; B can't receive its own.
      await expect(sendStock(deps(), a.ctx, { id: t.id, version: t.version, scanned: [tag(S1), tag(S1)] })).rejects.toMatchObject({ status: 404 });
      await expect(sendStock(deps(), b.ctx, { id: t.id, version: t.version, scanned: [tag(S1)] })).rejects.toMatchObject({ code: "invalid_input" }); // short parcel
      const sent = await sendStock(deps(), b.ctx, { id: t.id, version: t.version, scanned: [tag(S1), tag(S1)] });
      expect(sent.status).toBe("dispatched");
      expect(await onHand(B, S1)).toBe(3);
      await expect(receiveStock(deps(), b.ctx, { id: t.id, version: sent.version, scanned: [tag(S1)] })).rejects.toMatchObject({ status: 404 });
      // One piece arrived: short needs a note.
      await expect(receiveStock(deps(), a.ctx, { id: t.id, version: sent.version, scanned: [tag(S1)] })).rejects.toMatchObject({ code: "invalid_input" });
      const got = await receiveStock(deps(), a.ctx, { id: t.id, version: sent.version, scanned: [tag(S1)], note: "One missing in the box" });
      expect(got.status).toBe("received");
      expect(await onHand(A, S1)).toBe(1);
      expect((await storeTransfers(deps(), a.ctx)).map((x) => [x.number, x.direction])).toEqual([[t.number, "in"]]);
      // A request can be cancelled before it is sent.
      const t2 = await requestStock(deps(), a.ctx, { fromCode: B, lines: [{ productId: product.id, size: S1, qty: 1 }], note: "" });
      expect((await cancelStockRequest(deps(), a.ctx, { id: t2.id, version: t2.version, note: "Not needed" })).status).toBe("cancelled");
    });

    it("POS-STK-05 count by scan: preview, then post sets on-hand to what was counted (once per request id)", async () => {
      const { ctx } = await lead(A);
      await s.stock.apply(`m4-count-seed-${uuid()}`, [{ locationCode: A, productId: product.id, size: S2, delta: 4, reason: "receive" }], { actor: null, note: "seed" });
      const before1 = await onHand(A, S1);
      const scanned = [`${A}/R01`, tag(S2), tag(S2), tag(S2)];
      const p = await previewStoreCount(deps(), ctx, { scanned, zeroUnscanned: true });
      expect(p.lines.find((l) => l.size === S2)).toMatchObject({ system: 4, counted: 3, racks: ["R01"] });
      expect(p.lines.find((l) => l.size === S1)).toMatchObject({ system: before1, counted: 0 });
      expect(await onHand(A, S2)).toBe(4); // preview moves nothing
      await expect(previewStoreCount(deps(), ctx, { scanned: [`${B}/R01`, tag(S2)], zeroUnscanned: false })).rejects.toMatchObject({ code: "invalid_input" }); // another store's rack
      const requestId = uuid();
      const r = await postStoreCount(deps(), ctx, { scanned, zeroUnscanned: true, note: "Weekly count", requestId });
      expect(r.applied).toBe(true);
      expect([await onHand(A, S1), await onHand(A, S2)]).toEqual([0, 3]);
      expect((await postStoreCount(deps(), ctx, { scanned, zeroUnscanned: true, note: "Weekly count", requestId })).applied).toBe(false);
    });

    it("POS-STK-03 found (sold but not in the system) and damaged by scan; low stock lists this store only", async () => {
      const { ctx } = await lead(A);
      const before = await onHand(A, S1);
      await storeStockChange(deps(), ctx, { reason: "found", scanned: [tag(S1)], note: "Sold but not in the system", requestId: uuid() });
      expect(await onHand(A, S1)).toBe(before + 1);
      await storeStockChange(deps(), ctx, { reason: "damage", scanned: [tag(S1)], note: "Torn seam", requestId: uuid() });
      expect(await onHand(A, S1)).toBe(before);
      await expect(storeStockChange(deps(), ctx, { reason: "receive", scanned: [tag(S1)], note: "x", requestId: uuid() })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(storeStockChange(deps(), ctx, { reason: "damage", scanned: [tag(S2), tag(S2), tag(S2), tag(S2), tag(S2), tag(S2), tag(S2), tag(S2), tag(S2), tag(S2)], note: "Too many", requestId: uuid() })).rejects.toMatchObject({ code: "out_of_stock" });
      const low = await lowStockHere(deps(), ctx);
      expect(low.every((l) => l.here <= 2)).toBe(true);
      expect(low.some((l) => l.productId === product.id && l.size === S1)).toBe(true);
    });
  });
}
