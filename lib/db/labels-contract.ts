import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { createLabelJob } from "@/lib/codes/labels";
import { ensureDefaultWarehouse } from "@/lib/locations/store";
import { codeIndexFor } from "@/lib/codes/resolve";
import { normaliseSize } from "@/lib/codes/format";
import { siteUrl } from "@/lib/seo/site";
import { type StoresUnderTest, testTargets } from "./testing";

/**
 * CODE-30 label jobs contract (memory + every configured database). Imported from contract.test.ts.
 * The catalogue here is the mock adapter, so the code index is the derived one; the own-backend index + lock is
 * covered in codes-contract (`lockCodes`).
 */
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 2)!;
const [s1, s2] = product.sizes.map((s) => s.label);

for (const target of testTargets()) {
  describe(`label jobs contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    beforeAll(async () => {
      s = await target.setup();
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    const deps = () => ({ commerce: s.commerce, catalog: null, index: codeIndexFor(null, s.commerce), transfers: s.transfers, jobs: s.labelJobs });

    it("CODE-30: a product job takes SKU / title / colour from the catalogue; stored and listed", async () => {
      const job = await createLabelJob(deps(), { template: "bag-203", source: { type: "product", productId: product.id, quantities: { [s1]: 2, [s2]: 0 } } }, "stf_a");
      expect(job.total).toBe(2);
      expect(job.lines).toEqual([expect.objectContaining({ productId: product.id, size: s1, sku: `${product.sku}-${normaliseSize(s1)}`, colour: product.colour.name, qty: 2 })]);
      expect((await s.labelJobs.get(job.id))!.lines[0].sku).toBe(job.lines[0].sku);
      expect((await s.labelJobs.list(5)).some((j) => j.id === job.id)).toBe(true);
    });

    it("CODE-30: scans merge per unit; colour codes, junk and unknown codes are refused", async () => {
      const sku = `${product.sku}-${normaliseSize(s1)}`;
      const job = await createLabelJob(deps(), { template: "a4-65", source: { type: "scan", codes: [sku, sku.toLowerCase(), `${sku}\r\n`] } }, "stf_a");
      expect(job.lines).toHaveLength(1);
      expect(job.lines[0].qty).toBe(3);
      for (const codes of [[product.sku], ["<script>"], ["AH-NOPE-0000"], []]) {
        await expect(createLabelJob(deps(), { template: "a4-65", source: { type: "scan", codes } }, "stf_a")).rejects.toMatchObject({ name: "LabelError" });
      }
    });

    it("CODE-31 hang tag: needs MM/YYYY (not future) and real legal + care details; carries MRP and the /q/ link", async () => {
      const body = (mfd: unknown) => ({ template: "hang-300", mfd, source: { type: "product", productId: product.id, quantities: { [s1]: 1 } } });
      const now = new Date("2026-11-30T10:00:00Z");
      for (const bad of [undefined, "13/2026", "1/2026", "12/2026", "2026-11"]) await expect(createLabelJob(deps(), body(bad), "stf_h", now)).rejects.toMatchObject({ status: 422 });
      // Placeholder customer care → refused (never print "[TO BE PROVIDED…]" on a permanent tag).
      vi.stubEnv("SUPPORT_PHONE", "");
      vi.stubEnv("SUPPORT_EMAIL", "");
      await expect(createLabelJob(deps(), body("11/2026"), "stf_h", now)).rejects.toThrow(/customer-care/);
      vi.stubEnv("SUPPORT_EMAIL", "care@example.in");
      try {
        // The demo products still carry "[TO BE PROVIDED…]" legal data → refused, exactly as it must be.
        await expect(createLabelJob(deps(), body("11/2026"), "stf_h", now)).rejects.toThrow(/manufacturer, country of origin and net quantity/);
        // With real declarations it prints.
        const legal = { manufacturer: "Shree Garments, Plot 4, MIDC Bhosari, Pune 411026", countryOfOrigin: "India", netQuantity: "1 N (one piece)" };
        const real = { ...s.commerce, getProductById: async (id: string) => {
          const p = await s.commerce.getProductById(id);
          return p ? { ...p, legal } : null;
        } };
        const job = await createLabelJob({ ...deps(), commerce: real }, body("11/2026"), "stf_h", now);
        // The QR points at this site's own /q/ link (SITE_URL is read once at start-up).
        expect(job.hang).toEqual({ mfd: "11/2026", care: "care@example.in", qrBase: siteUrl("/q/") });
        expect(job.lines[0]).toMatchObject({ mrp: product.mrp, legal });
        expect((await s.labelJobs.get(job.id))!.hang?.mfd).toBe("11/2026");
        // Bag tags don't carry legal data.
        const bag = await createLabelJob(deps(), { template: "bag-300", source: { type: "product", productId: product.id, quantities: { [s1]: 1 } } }, "stf_h", now);
        expect(bag.lines[0].legal).toBeUndefined();
        expect(bag.hang).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("CODE-32 rack labels: location from the store list; rack names allow-listed; codes LOC/RACK", async () => {
      const wh = await ensureDefaultWarehouse(s.locations);
      const job = await createLabelJob({ ...deps(), locations: s.locations }, { template: "bag-300", source: { type: "racks", locationId: wh.id, racks: ["r01", "R01", "B2-TOP"] } }, "stf_r");
      expect(job.lines.map((l) => [l.kind, l.sku])).toEqual([["rack", "WH-01/R01"], ["rack", "WH-01/B2-TOP"]]);
      for (const racks of [["R 1"], ["<x>"], [], Array.from({ length: 201 }, (_, i) => `R${i}`)]) {
        await expect(createLabelJob({ ...deps(), locations: s.locations }, { template: "bag-300", source: { type: "racks", locationId: wh.id, racks } }, "stf_r")).rejects.toMatchObject({ status: 422 });
      }
      await expect(createLabelJob({ ...deps(), locations: s.locations }, { template: "bag-300", source: { type: "racks", locationId: "loc_nope", racks: ["R1"] } }, "stf_r")).rejects.toMatchObject({ status: 422 });
    });

    it("CODE-30: per-job and per-day caps; bad template / source / quantity refused", async () => {
      const big = (n: number) => ({ template: "bag-203", source: { type: "product", productId: product.id, quantities: { [s1]: n } } });
      await expect(createLabelJob(deps(), big(501), "stf_cap")).rejects.toMatchObject({ status: 422 });
      for (let i = 0; i < 4; i++) await createLabelJob(deps(), big(500), "stf_cap");
      await expect(createLabelJob(deps(), big(1), "stf_cap")).rejects.toMatchObject({ status: 429 });
      expect((await createLabelJob(deps(), big(1), "stf_other")).total).toBe(1); // per person
      await expect(createLabelJob(deps(), { ...big(1), template: "huge" }, "stf_b")).rejects.toMatchObject({ status: 422 });
      await expect(createLabelJob(deps(), { template: "bag-203", source: { type: "everything" } }, "stf_b")).rejects.toMatchObject({ status: 422 });
      await expect(createLabelJob(deps(), { template: "bag-203", source: { type: "product", productId: product.id, quantities: { [s1]: -1 } } }, "stf_b")).rejects.toMatchObject({ status: 422 });
      await expect(createLabelJob(deps(), { template: "bag-203", source: { type: "product", productId: product.id, quantities: { XXXL9: 1 } } }, "stf_b")).rejects.toMatchObject({ status: 422 });
    }, 30_000);
  });
}
