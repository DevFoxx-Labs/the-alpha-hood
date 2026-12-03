import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CatalogStore, CatalogConflictError, type ProductRecord } from "@/lib/catalog/store";
import { assertDestructiveAllowed } from "./config";
import { createDbStores } from "./index";
import { MONGO_MIGRATIONS } from "./migrations/mongo";
import { backfillProductCodes } from "./migrations/sql";
import { getMongo } from "./mongo";
import { getSqlDb } from "./sql";
import { type StoresUnderTest, testTargets } from "./testing";

/**
 * CODE-11 code index contract (memory + every configured database). Imported from contract.test.ts.
 * The index is written in the SAME transaction as the product; codes are never reused; races end in one winner.
 */
const rec = (id: string, sku: string, sizes: { label: string; sku?: string; barcode?: string }[], over: Partial<ProductRecord> = {}): ProductRecord =>
  ({
    id,
    handle: id.replace(/_/g, "-"),
    title: `Code test ${id}`,
    category: "hoodies",
    price: 100_000,
    mrp: 120_000,
    colour: { name: "Black", hex: "#111111", handle: id.replace(/_/g, "-") },
    sizes: sizes.map((s) => ({ stock: 1, ...s })),
    images: [],
    attributes: {},
    colourFamily: "black",
    createdAt: "2026-11-30T00:00:00.000Z",
    popularity: 0,
    tags: [],
    styleId: `style_${id}`,
    sku,
    description: "x",
    specs: [],
    sizeChart: "tops",
    legal: { manufacturer: "x", countryOfOrigin: "India", netQuantity: "1 N" },
    status: "draft",
    version: 1,
    updatedAt: "2026-11-30T00:00:00.000Z",
    ...over,
  }) as ProductRecord;

for (const target of testTargets()) {
  describe(`product codes contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    let store: CatalogStore;
    beforeAll(async () => {
      s = await target.setup();
      store = s.catalog;
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });

    it("CODE-11: insert writes every code; replace retires dropped codes and re-activates returning ones", async () => {
      await store.insert(rec("prd_codes_a", "AH-HD-0101-BLK", [{ label: "M", sku: "AH-HD-0101-BLK-M" }, { label: "L", sku: "AH-HD-0101-BLK-L", barcode: "4006381333931" }]));
      expect(await store.findCode("ah-hd-0101-blk-m")).toMatchObject({ kind: "size_sku", productId: "prd_codes_a", size: "M", status: "active" });
      expect(await store.findCode("4006381333931")).toMatchObject({ kind: "gtin", size: "L" });
      expect(await store.findCode("AH-HD-0101-BLK")).toMatchObject({ kind: "colour_sku", size: null });
      expect(await store.replace(rec("prd_codes_a", "AH-HD-0101-BLK", [{ label: "M", sku: "AH-HD-0101-BLK-M" }], { version: 2 }), 1)).toBe(true);
      expect(await store.findCode("AH-HD-0101-BLK-L")).toMatchObject({ status: "retired" });
      expect(await store.findCode("4006381333931")).toMatchObject({ status: "retired" });
      expect(await store.replace(rec("prd_codes_a", "AH-HD-0101-BLK", [{ label: "M", sku: "AH-HD-0101-BLK-M" }, { label: "L", sku: "AH-HD-0101-BLK-L" }], { version: 3 }), 2)).toBe(true);
      expect(await store.findCode("AH-HD-0101-BLK-L")).toMatchObject({ status: "active" });
      // A stale version writes nothing — not even codes.
      expect(await store.replace(rec("prd_codes_a", "AH-HD-0101-BLK", [{ label: "XL", sku: "AH-HD-0101-BLK-XL" }], { version: 9 }), 1)).toBe(false);
      expect(await store.findCode("AH-HD-0101-BLK-XL")).toBeNull();
    });

    it("CODE-11: a code of another product — even retired — is refused; nothing of the failed write remains", async () => {
      await expect(store.insert(rec("prd_codes_b", "AH-HD-0102-BLK", [{ label: "M", sku: "AH-HD-0101-BLK-M" }]))).rejects.toBeInstanceOf(CatalogConflictError);
      expect(await store.getRecord("prd_codes_b")).toBeNull();
      expect(await store.findCode("AH-HD-0102-BLK")).toBeNull();
      // 4006381333931 is retired on prd_codes_a: never reused by another product.
      await expect(store.insert(rec("prd_codes_c", "AH-HD-0103-BLK", [{ label: "M", barcode: "4006381333931" }]))).rejects.toBeInstanceOf(CatalogConflictError);
      // writeMany is all-or-nothing too.
      await expect(store.writeMany([rec("prd_codes_d", "AH-HD-0104-BLK", [{ label: "M", sku: "AH-HD-0104-BLK-M" }]), rec("prd_codes_e", "AH-HD-0105-BLK", [{ label: "M", sku: "AH-HD-0101-BLK-M" }])], [])).rejects.toBeInstanceOf(CatalogConflictError);
      expect(await store.findCode("AH-HD-0104-BLK-M")).toBeNull();
    });

    it("CODE-11: two products racing for one code — exactly one wins", async () => {
      const race = await Promise.allSettled([1, 2, 3].map((i) => store.insert(rec(`prd_codes_race_${i}`, `AH-HD-02${i}0-BLK`, [{ label: "M", sku: "AH-HD-9999-RACE-M" }]))));
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(race.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof CatalogConflictError)).toBe(true);
    }, 30_000);

    it("CODE-03/30: printing locks codes once (first print time kept)", async () => {
      const t1 = new Date("2026-12-01T10:00:00.000Z");
      expect(await store.lockCodes(["ah-hd-0101-blk-m", "AH-NOPE"], t1)).toBe(1);
      expect(await store.lockCodes(["AH-HD-0101-BLK-M"], new Date("2026-12-02T10:00:00.000Z"))).toBe(0);
      expect((await store.findCode("AH-HD-0101-BLK-M"))!.lockedAt).toBe(t1.toISOString());
      expect((await store.findCode("AH-HD-0101-BLK-L"))!.lockedAt ?? null).toBeNull();
    });

    it("CODE-02: style numbers are unique under parallel calls", async () => {
      const ns = await Promise.all(Array.from({ length: 8 }, () => store.nextStyleNumber()));
      expect(new Set(ns).size).toBe(8);
    });

    if (target.cfg) {
      it("migration 020 backfill on existing products: fills missing size SKUs once, keeps typed ones, writes the index", async () => {
        assertDestructiveAllowed(target.cfg!, { NODE_ENV: "test" });
        const old = rec("prd_codes_old", "AH-TSH-002-JET", [{ label: "M" }, { label: "UK 9" }, { label: "L", sku: "SUPPLIER-77" }]);
        if (target.cfg!.driver === "mongodb") {
          const { db } = await getMongo(target.cfg!);
          await db.collection("products").insertOne({ ...old, _id: old.id } as never);
          const m = MONGO_MIGRATIONS.find((x) => x.name === "2026_12_05_020_product_codes")!;
          await m.up(db);
          await m.up(db);
        } else {
          const db = getSqlDb(target.cfg!) as unknown as Kysely<{ products: Record<string, unknown> }>;
          await db.insertInto("products").values({ id: old.id, handle: old.handle, sku: old.sku, style_id: old.styleId, category: old.category, status: old.status, created_at: new Date(old.createdAt), updated_at: new Date(old.updatedAt), version: 1, doc: JSON.stringify(old) }).execute();
          const first = await backfillProductCodes(db as never);
          await backfillProductCodes(db as never);
          expect(first.filled).toBeGreaterThanOrEqual(2);
        }
        const fresh = createDbStores(target.cfg!).catalog;
        const r = (await fresh.getRecord("prd_codes_old"))!;
        expect(r.sizes.map((x) => x.sku)).toEqual(["AH-TSH-002-JET-M", "AH-TSH-002-JET-UK9", "SUPPLIER-77"]);
        expect(r.version).toBe(2); // one bump, not two
        expect(await fresh.findCode("SUPPLIER-77")).toMatchObject({ productId: "prd_codes_old", size: "L" });
        expect(await fresh.findCode("AH-TSH-002-JET")).toMatchObject({ kind: "colour_sku" });
      }, 60_000);
    }
  });
}
