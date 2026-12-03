import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocation, ensureDefaultWarehouse, listLocations, updateLocation } from "@/lib/locations/store";
import { DEFAULT_WAREHOUSE_CODE, emptyDraft, isPublicLocation, LocationInputError } from "@/lib/locations/types";
import { type StoresUnderTest, testTargets } from "./testing";

/**
 * OMNI-M0 (LOC-01) location store contract, on memory + every configured database. Imported from contract.test.ts
 * so the database suites run one after another.
 */
const store = (over: Record<string, unknown> = {}) => ({
  ...emptyDraft("store"),
  name: "Bandra West",
  status: "active",
  address: { line1: "Shop 4, Linking Road", line2: "Bandra West", landmark: "", city: "Mumbai", state: "Maharashtra", pincode: "400050" },
  geo: { lat: 19.0596, lng: 72.8295 },
  phone: "022 2640 1234",
  showOnLocator: true,
  ...over,
});

for (const target of testTargets()) {
  describe(`locations contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    beforeAll(async () => {
      s = await target.setup();
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });

    it("LOC-01: the default warehouse is created once, even under a race, and is never public", async () => {
      const made = await Promise.all([1, 2, 3, 4].map(() => ensureDefaultWarehouse(s.locations)));
      expect(new Set(made.map((l) => l.id)).size).toBe(1);
      const list = await listLocations(s.locations);
      const wh = list.filter((l) => l.code === DEFAULT_WAREHOUSE_CODE);
      expect(wh).toHaveLength(1);
      expect(wh[0]).toMatchObject({ type: "warehouse", status: "active", showOnLocator: false, capabilities: { fulfilsOnline: true, sellsInStore: false } });
      expect(isPublicLocation(wh[0])).toBe(false);
    });

    it("LOC-01: create → read by id / code / slug; code is UNIQUE and normalised; phone stored as +91", async () => {
      const l = await createLocation(s.locations, { code: "mum-01", draft: store() });
      expect(l).toMatchObject({ code: "MUM-01", slug: "mumbai-bandra-west", version: 1, phone: "+912226401234", geo: { lat: 19.0596, lng: 72.8295 } });
      expect((await s.locations.get(l.id))?.code).toBe("MUM-01");
      expect((await s.locations.getByCode("MUM-01"))?.id).toBe(l.id);
      expect((await s.locations.getBySlug("mumbai-bandra-west"))?.id).toBe(l.id);
      expect(isPublicLocation(l)).toBe(true);
      await expect(createLocation(s.locations, { code: "MUM-01", draft: store({ name: "Other" }) })).rejects.toBeInstanceOf(LocationInputError);
    });

    it("LOC-01: same name in the same city gets a free page address; parallel creates never share a code", async () => {
      const second = await createLocation(s.locations, { code: "MUM-02", draft: store() });
      expect(second.slug).toBe("mumbai-bandra-west-2");
      const race = await Promise.allSettled([1, 2, 3].map((i) => createLocation(s.locations, { code: "PUN-01", draft: store({ name: `Pune ${i}`, address: { ...store().address, city: "Pune" } }) })));
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((await s.locations.list()).filter((l) => l.code === "PUN-01")).toHaveLength(1);
    });

    it("LOC-01: edits are optimistic — a stale version is refused; code never changes", async () => {
      const l = (await s.locations.getByCode("MUM-01"))!;
      const saved = await updateLocation(s.locations, l.id, { version: l.version, draft: { ...store(), name: "Bandra Linking Road", code: "HACK-99" } });
      expect(saved).toMatchObject({ code: "MUM-01", name: "Bandra Linking Road", slug: "mumbai-bandra-linking-road", version: 2 });
      expect(await updateLocation(s.locations, l.id, { version: l.version, draft: store({ name: "Lost update" }) })).toBeNull();
      expect((await s.locations.get(l.id))?.name).toBe("Bandra Linking Road");
      const both = await Promise.all([3, 3].map((n) => updateLocation(s.locations, l.id, { version: 2, draft: store({ name: `Edit ${n}` }) })));
      expect(both.filter(Boolean)).toHaveLength(1);
    });

    it("LOC-01: the default warehouse can't be closed, made public or stop shipping online orders", async () => {
      const wh = (await s.locations.getByCode(DEFAULT_WAREHOUSE_CODE))!;
      const valid = { ...emptyDraft("warehouse"), name: "Main warehouse", address: { line1: "Unit 7, Logistics Park", line2: "", landmark: "", city: "Bhiwandi", state: "Maharashtra", pincode: "421302" } };
      await expect(updateLocation(s.locations, wh.id, { version: wh.version, draft: { ...valid, status: "closed" } })).rejects.toBeInstanceOf(LocationInputError);
      await expect(updateLocation(s.locations, wh.id, { version: wh.version, draft: { ...valid, showOnLocator: true } })).rejects.toBeInstanceOf(LocationInputError);
      await expect(updateLocation(s.locations, wh.id, { version: wh.version, draft: { ...valid, capabilities: { ...valid.capabilities, fulfilsOnline: false } } })).rejects.toBeInstanceOf(LocationInputError);
      const ok = await updateLocation(s.locations, wh.id, { version: wh.version, draft: valid });
      expect(ok).toMatchObject({ slug: "warehouse-wh-01", address: { city: "Bhiwandi" } });
    });
  });
}
