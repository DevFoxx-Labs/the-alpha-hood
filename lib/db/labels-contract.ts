import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { createLabelJob } from "@/lib/codes/labels";
import { codeIndexFor } from "@/lib/codes/resolve";
import { normaliseSize } from "@/lib/codes/format";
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
    }, 60_000);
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
