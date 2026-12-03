import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { StockError } from "@/lib/stock/ledger";
import { changeStoreStock, stockMatrix } from "@/lib/stock/service";
import type { Kysely } from "kysely";
import { assertDestructiveAllowed } from "./config";
import { createDbStores } from "./index";
import { MONGO_MIGRATIONS } from "./migrations/mongo";
import { sqlMigrations } from "./migrations/sql";
import { getMongo } from "./mongo";
import { getSqlDb } from "./sql";
import { type StoresUnderTest, testTargets } from "./testing";

/**
 * INV-01 stock-by-location contract, on memory + every configured database. Imported from contract.test.ts.
 * Covers: all-or-nothing batches, never below zero, idempotent retries, parallel takes of the last unit, WH-01
 * refused by the ledger, and (databases) that every online-pool change leaves a movement explaining the number.
 */
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 2 && p.sizes.every((s) => s.stock >= 3))!;
const [s1, s2] = product.sizes.map((s) => s.label);
const uuid = () => crypto.randomUUID();
const store = (city: string) => ({
  ...emptyDraft("store"),
  name: `Stock test ${city}`,
  status: "active",
  address: { line1: "Shop 1, Test Road", line2: "", landmark: "", city, state: "Maharashtra", pincode: "400050" },
});

for (const target of testTargets()) {
  describe(`stock by location contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    let locId = "";
    beforeAll(async () => {
      s = await target.setup();
      await ensureDefaultWarehouse(s.locations);
      locId = (await createLocation(s.locations, { code: "STK-01", draft: store("Mumbai") })).id;
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    const deps = () => ({ commerce: s.commerce, locations: s.locations, ledger: s.stock });

    it("INV-01: receive / damage / count at a store; every change is a movement; retries apply once", async () => {
      const req = uuid();
      const first = await changeStoreStock(deps(), { locationId: locId, productId: product.id, reason: "receive", quantities: { [s1]: 5, [s2]: 2 }, note: "DC 1042", requestId: req }, "staff_1");
      const again = await changeStoreStock(deps(), { locationId: locId, productId: product.id, reason: "receive", quantities: { [s1]: 5, [s2]: 2 }, note: "DC 1042", requestId: req }, "staff_1");
      expect([first.applied, again.applied]).toEqual([true, false]);
      await changeStoreStock(deps(), { locationId: locId, productId: product.id, reason: "damage", quantities: { [s1]: 1 }, note: "Torn seam", requestId: uuid() }, "staff_1");
      await changeStoreStock(deps(), { locationId: locId, productId: product.id, reason: "count", quantities: { [s1]: 3 }, note: "Count sheet 7", requestId: uuid() }, "staff_2");
      const lv = await s.stock.levels({ locationCodes: ["STK-01"], productIds: [product.id] });
      expect(Object.fromEntries(lv.map((l) => [l.size, l.onHand]))).toEqual({ [s1]: 3, [s2]: 2 });
      const h = await s.stock.history("STK-01", product.id, s1);
      expect(h.map((m) => [m.reason, m.delta, m.onHandAfter])).toEqual([
        ["count", -1, 3],
        ["damage", -1, 4],
        ["receive", 5, 5],
      ]);
      expect(h[0]).toMatchObject({ actor: "staff_2", note: "Count sheet 7" });
    });

    it("INV-01: all-or-nothing and never below zero; the last unit goes to exactly one of parallel takes", async () => {
      await expect(changeStoreStock(deps(), { locationId: locId, productId: product.id, reason: "damage", quantities: { [s1]: 1, [s2]: 5 }, note: "Too many", requestId: uuid() }, "x")).rejects.toMatchObject({ code: "below_zero" });
      expect((await s.stock.levels({ locationCodes: ["STK-01"], productIds: [product.id] })).find((l) => l.size === s1)!.onHand).toBe(3); // s1 untouched
      await changeStoreStock(deps(), { locationId: locId, productId: product.id, reason: "count", quantities: { [s2]: 1 }, note: "Recount", requestId: uuid() }, "x");
      const race = await Promise.allSettled([1, 2, 3, 4].map(() => s.stock.apply(`race-${uuid()}`, [{ locationCode: "STK-01", productId: product.id, size: s2, delta: -1, reason: "damage" }], { actor: null, note: "race" })));
      expect(race.filter((r) => r.status === "fulfilled" && r.value === true)).toHaveLength(1);
      expect(race.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof StockError)).toBe(true);
      expect((await s.stock.levels({ locationCodes: ["STK-01"], productIds: [product.id] })).find((l) => l.size === s2)!.onHand).toBe(0);
    }, 30_000);

    it("INV-01: WH-01 never changes through the ledger (only through checkout's inventory); bad input refused", async () => {
      await expect(s.stock.apply(`wh-${uuid()}`, [{ locationCode: "WH-01", productId: product.id, size: s1, delta: 1, reason: "found" }], { actor: null, note: "x" })).rejects.toMatchObject({ code: "warehouse_managed_by_checkout" });
      const wh = (await s.locations.getByCode("WH-01"))!;
      await expect(changeStoreStock(deps(), { locationId: wh.id, productId: product.id, reason: "receive", quantities: { [s1]: 1 }, note: "nope", requestId: uuid() }, "x")).rejects.toMatchObject({ code: "warehouse_managed_by_checkout" });
      await expect(changeStoreStock(deps(), { locationId: locId, productId: product.id, reason: "sale", quantities: { [s1]: 1 }, note: "nope", requestId: uuid() }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(changeStoreStock(deps(), { locationId: locId, productId: product.id, reason: "receive", quantities: { XXL9: 1 }, note: "nope", requestId: uuid() }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(changeStoreStock(deps(), { locationId: locId, productId: product.id, reason: "receive", quantities: { [s1]: -3 }, note: "nope", requestId: uuid() }, "x")).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("INV-02: the matrix shows WH-01 from checkout's numbers, stores from the ledger, and the online sellable stock", async () => {
      const ref = `hold-${uuid()}`;
      await s.commerce.inventory.reserve(ref, [{ productId: product.id, size: s1, quantity: 1 }], 60_000);
      const m = await stockMatrix(deps(), { search: product.id });
      const row = m.rows.find((r) => r.productId === product.id)!;
      expect(m.locations[0].code).toBe("WH-01");
      expect(row.cells["STK-01"][s1]).toBe(3);
      expect(row.held[s1]).toBe(1);
      expect(row.onlineAvailable[s1]).toBe(row.cells["WH-01"][s1] - 1); // store stock is NOT sold online yet
      await s.commerce.inventory.release(ref);
    });

    it("CODE-42: an adjust with a ref applies once, even when retried in parallel", async () => {
      const inv = s.commerce.inventory;
      const before = await inv.available(product.id, s1);
      const ref = `receive:${uuid()}:${product.id}:${s1}`;
      const results = await Promise.all([1, 2, 3].map(() => inv.adjust(product.id, s1, 4, { ref, reason: "receive", actor: "stf_r", note: "Challan 9" })));
      expect(await inv.available(product.id, s1)).toBe(before + 4);
      expect(Math.max(...results)).toBe(before + 4);
      if (target.cfg) {
        const m = (await createDbStores(target.cfg!).stock.history("WH-01", product.id, s1, 500)).filter((x) => x.ref === ref);
        expect(m).toEqual([expect.objectContaining({ reason: "receive", delta: 4, actor: "stf_r", note: "Challan 9" })]);
      }
    }, 30_000);

    if (target.cfg) {
      it("INV-01: every WH-01 change writes a movement — the ledger sums to the level", async () => {
        const inv = s.commerce.inventory;
        const ref = `ledger-${uuid()}`;
        await inv.reserve(ref, [{ productId: product.id, size: s2, quantity: 2 }], 60_000);
        await inv.commit(ref);
        await inv.commit(ref);
        await inv.restock(`cancel:${ref}`, [{ productId: product.id, size: s2, quantity: 1 }]);
        await inv.restock(`cancel:${ref}`, [{ productId: product.id, size: s2, quantity: 1 }]);
        await inv.adjust(product.id, s2, 4, { actor: "staff_9", note: "Cycle count" });
        const fresh = createDbStores(target.cfg!);
        const level = (await fresh.stock.levels({ locationCodes: ["WH-01"], productIds: [product.id] })).find((l) => l.size === s2)!.onHand;
        const moves = await fresh.stock.history("WH-01", product.id, s2, 500);
        expect(moves.reduce((n, m) => n + m.delta, 0)).toBe(level);
        expect(moves.map((m) => m.reason)).toEqual(expect.arrayContaining(["opening", "sale", "restock", "adjust"]));
        expect(moves.filter((m) => m.reason === "sale")).toHaveLength(1);
        expect(moves.find((m) => m.reason === "adjust")).toMatchObject({ actor: "staff_9", note: "Cycle count", delta: 4 });
      }, 30_000);

      it("migration 018 on existing data: the old single pool is copied into WH-01 once (re-run is a no-op)", async () => {
        // Runs LAST in this suite: it drops and rebuilds the stock tables of this local _test database.
        assertDestructiveAllowed(target.cfg!, { NODE_ENV: "test" });
        const name = "2026_12_03_018_stock_by_location";
        if (target.cfg!.driver === "mongodb") {
          const { db } = await getMongo(target.cfg!);
          const m = MONGO_MIGRATIONS.find((x) => x.name === name)!;
          await m.down(db);
          await db.collection<{ _id: string }>("inventory_skus").deleteMany({});
          await db.collection<{ _id: string; product_id: string; size: string; on_hand: number }>("inventory_skus").insertMany([
            { _id: "p_old::M", product_id: "p_old", size: "M", on_hand: 7 },
            { _id: "p_old::L", product_id: "p_old", size: "L", on_hand: 0 },
          ]);
          await m.up(db);
          await m.up(db);
        } else {
          const db = getSqlDb(target.cfg!) as unknown as Kysely<{ inventory_skus: { product_id: string; size: string; on_hand: number } }>;
          const m = sqlMigrations(target.cfg!.driver)[name];
          await m.down!(db);
          await db.deleteFrom("inventory_skus").execute();
          await db.insertInto("inventory_skus").values([{ product_id: "p_old", size: "M", on_hand: 7 }, { product_id: "p_old", size: "L", on_hand: 0 }]).execute();
          await m.up(db);
          await m.up(db);
        }
        const fresh = createDbStores(target.cfg!);
        const levels = await fresh.stock.levels({ productIds: ["p_old"] });
        expect(levels.map((l) => [l.locationCode, l.size, l.onHand]).sort()).toEqual([["WH-01", "L", 0], ["WH-01", "M", 7]]);
        const moves = await fresh.stock.history("WH-01", "p_old", "M");
        expect(moves).toHaveLength(1);
        expect(moves[0]).toMatchObject({ reason: "opening", delta: 7, onHandAfter: 7 });
      }, 60_000);
    }
  });
}
