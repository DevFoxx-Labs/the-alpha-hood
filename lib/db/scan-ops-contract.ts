import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { normaliseSize } from "@/lib/codes/format";
import { codeIndexFor } from "@/lib/codes/resolve";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { posLookup } from "@/lib/pos/lookup";
import { postCount, previewCount, scanStoreChange } from "@/lib/stock/scan-ops";
import { createTransfer, dispatchTransfer, receiveTransfer } from "@/lib/stock/transfers";
import { type StoresUnderTest, testTargets } from "./testing";

/**
 * CODE-M4 store scanning contract (memory + every configured database). Imported from contract.test.ts.
 * CODE-50 transfers by scan, CODE-51 receive / found / damage by scan, CODE-52 counts with racks, CODE-53 POS lookup.
 */
const product = MOCK_PRODUCTS.find((p) => p.sizes.filter((s) => s.stock >= 6).length >= 2)!;
const [a, b] = product.sizes.filter((s) => s.stock >= 6).map((s) => s.label);
const sku = (size: string) => `${product.sku}-${normaliseSize(size)}`;
const other = MOCK_PRODUCTS.find((p) => p.id !== product.id && p.sizes.length > 0)!;
const otherSku = `${other.sku}-${normaliseSize(other.sizes[0].label)}`;
const uuid = () => crypto.randomUUID();

for (const target of testTargets()) {
  describe(`store scanning contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    let wh = "";
    let store = "";
    beforeAll(async () => {
      s = await target.setup();
      wh = (await ensureDefaultWarehouse(s.locations)).id;
      store = (await createLocation(s.locations, { code: "SCN-01", draft: { ...emptyDraft("store"), name: "Scan store", status: "active", address: { line1: "Shop 5, Scan Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } })).id;
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    const index = () => codeIndexFor(null, s.commerce);
    const tDeps = () => ({ commerce: s.commerce, locations: s.locations, transfers: s.transfers, index: index() });
    const oDeps = () => ({ commerce: s.commerce, locations: s.locations, ledger: s.stock, index: index() });
    const level = async (size: string) => (await s.stock.levels({ locationCodes: ["SCN-01"], productIds: [product.id] })).find((l) => l.size === size)?.onHand ?? 0;

    it("CODE-50: scan out must match exactly; scan in counts what arrived, a missing piece is the shortfall, a stranger is refused", async () => {
      const t = await createTransfer(tDeps(), { fromId: wh, toId: store, lines: [{ productId: product.id, size: a, qty: 2 }, { productId: product.id, size: b, qty: 1 }], note: "" }, "x");
      await expect(dispatchTransfer(tDeps(), { id: t.id, version: 1, note: "", scanned: [sku(a), sku(b)] }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(dispatchTransfer(tDeps(), { id: t.id, version: 1, note: "", scanned: [sku(a), sku(a), sku(b), otherSku] }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      expect((await s.transfers.get(t.id))!.status).toBe("requested"); // nothing moved
      const sent = (await dispatchTransfer(tDeps(), { id: t.id, version: 1, note: "", scanned: [sku(b), sku(a).toLowerCase(), sku(a)] }, "x"))!;
      expect(sent.status).toBe("dispatched");
      await expect(receiveTransfer(tDeps(), { id: t.id, version: sent.version, note: "", scanned: [sku(a), otherSku] }, "y")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(receiveTransfer(tDeps(), { id: t.id, version: sent.version, note: "", scanned: [sku(a), sku(b)] }, "y")).rejects.toMatchObject({ code: "invalid_input" }); // 1 short, no note
      const got = (await receiveTransfer(tDeps(), { id: t.id, version: sent.version, note: "One tee missing from the box", scanned: [sku(a), sku(b)] }, "y"))!;
      expect(got.lines.map((l) => l.received)).toEqual([1, 1]);
      expect([await level(a), await level(b)]).toEqual([1, 1]);
    }, 30_000);

    it("CODE-51: receive / found / damage by scan at a store; idempotent; non-labels refused; WH-01 only receives", async () => {
      const requestId = uuid();
      const body = { locationId: store, reason: "receive", scanned: [sku(a), sku(a), sku(b)], note: "DC 77", requestId };
      expect(await scanStoreChange(oDeps(), body, "x")).toMatchObject({ applied: true, total: 3 });
      expect(await scanStoreChange(oDeps(), body, "x")).toMatchObject({ applied: false });
      expect([await level(a), await level(b)]).toEqual([3, 2]);
      await scanStoreChange(oDeps(), { ...body, reason: "damage", scanned: [sku(b)], requestId: uuid() }, "x");
      expect(await level(b)).toBe(1);
      await expect(scanStoreChange(oDeps(), { ...body, scanned: [product.sku], requestId: uuid() }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(scanStoreChange(oDeps(), { ...body, locationId: wh, reason: "found", requestId: uuid() }, "x")).rejects.toMatchObject({ code: "warehouse_managed_by_checkout" });
      const before = await s.commerce.inventory.available(product.id, a);
      await scanStoreChange(oDeps(), { ...body, locationId: wh, scanned: [sku(a)], requestId: uuid() }, "x");
      expect(await s.commerce.inventory.available(product.id, a)).toBe(before + 1);
    }, 30_000);

    it("CODE-52: preview shows system vs counted; post sets counts once; racks recorded; another store's rack refused", async () => {
      const scanned = ["SCN-01/R01", sku(a), sku(a), "SCN-01/R02", sku(a), sku(b), sku(b)];
      const p = await previewCount(oDeps(), { locationId: store, scanned, zeroUnscanned: false });
      const byLine = Object.fromEntries(p.lines.map((l) => [l.size, [l.system, l.counted, l.racks]]));
      expect(byLine).toEqual({ [a]: [3, 3, ["R01", "R02"]], [b]: [1, 2, ["R02"]] });
      expect([await level(a), await level(b)]).toEqual([3, 1]); // a preview moves nothing
      const requestId = uuid();
      const r = await postCount(oDeps(), { locationId: store, scanned, zeroUnscanned: false, note: "Weekly count", requestId }, "lead");
      expect(r).toMatchObject({ applied: true, changed: 1 });
      expect(await postCount(oDeps(), { locationId: store, scanned, zeroUnscanned: false, note: "Weekly count", requestId }, "lead")).toMatchObject({ changed: 0 });
      expect([await level(a), await level(b)]).toEqual([3, 2]);
      // A full count of the product: sizes not scanned become 0.
      const full = await previewCount(oDeps(), { locationId: store, scanned: [sku(a)], zeroUnscanned: true });
      expect(full.lines.find((l) => l.size === b)).toMatchObject({ system: 2, counted: 0 });
      await expect(previewCount(oDeps(), { locationId: store, scanned: ["MUM-09/R01", sku(a)], zeroUnscanned: false })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(postCount(oDeps(), { locationId: store, scanned: [sku(a)], zeroUnscanned: false, note: "", requestId: uuid() }, "x")).rejects.toMatchObject({ code: "invalid_input" });
    }, 30_000);

    it("CODE-53: POS lookup — here, other stores and online for a scanned unit; colour code asks for a size", async () => {
      const u = await posLookup({ commerce: s.commerce, locations: s.locations, ledger: s.stock, transfers: s.transfers, index: index() }, "SCN-01", sku(a));
      expect(u).toMatchObject({ kind: "unit", productId: product.id, size: a, here: 3, price: product.price });
      if (u.kind === "unit") expect(u.online).toBe(await s.commerce.inventory.available(product.id, a));
      expect(await posLookup({ commerce: s.commerce, locations: s.locations, ledger: s.stock, index: index() }, "SCN-01", product.sku)).toMatchObject({ kind: "colour" });
      expect(await posLookup({ commerce: s.commerce, locations: s.locations, ledger: s.stock, index: index() }, "SCN-01", "<x>")).toMatchObject({ kind: "unknown" });
    }, 30_000);
  });
}
