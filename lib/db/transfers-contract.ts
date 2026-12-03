import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { createLocation, ensureDefaultWarehouse } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { changeStoreStock, stockMatrix } from "@/lib/stock/service";
import { cancelTransfer, createTransfer, dispatchTransfer, inTransitByLocation, receiveTransfer } from "@/lib/stock/transfers";
import { type StoresUnderTest, testTargets } from "./testing";

/**
 * INV-05 transfer contract (memory + every configured database). Imported from contract.test.ts.
 * The money-like rules: stock leaves the source exactly once, arrives exactly once, never below zero, never takes
 * units a checkout holds, and a short delivery is written off (not silently returned).
 */
const product = MOCK_PRODUCTS.find((p) => p.sizes.filter((s) => s.stock >= 6).length >= 2)!;
const [a, b] = product.sizes.filter((s) => s.stock >= 6).map((s) => s.label);
const draft = (city: string, state = "Maharashtra") => ({
  ...emptyDraft("store"),
  name: `Transfer test ${city}`,
  status: "active",
  address: { line1: "Shop 2, Test Road", line2: "", landmark: "", city, state, pincode: "411045" },
});

for (const target of testTargets()) {
  describe(`stock transfers contract · ${target.name}`, () => {
    let s: StoresUnderTest;
    let wh = "";
    let pune = "";
    let goa = "";
    beforeAll(async () => {
      s = await target.setup();
      wh = (await ensureDefaultWarehouse(s.locations)).id;
      pune = (await createLocation(s.locations, { code: "TRP-01", draft: draft("Pune") })).id;
      goa = (await createLocation(s.locations, { code: "TRG-01", draft: draft("Panaji", "Goa") })).id;
    }, 120_000);
    afterAll(async () => {
      await target.teardown();
    });
    const deps = () => ({ commerce: s.commerce, locations: s.locations, transfers: s.transfers });
    const level = async (code: string, size: string) => (await s.stock.levels({ locationCodes: [code], productIds: [product.id] })).find((l) => l.size === size)?.onHand ?? 0;

    it("INV-05: WH-01 → store: out once on dispatch (in transit), in once on receive; numbers add up", async () => {
      const whBefore = await s.commerce.inventory.available(product.id, a);
      const t = await createTransfer(deps(), { fromId: wh, toId: pune, lines: [{ productId: product.id, size: a, qty: 3 }, { productId: product.id, size: b, qty: 2 }], note: "Opening stock for Pune" }, "staff_1");
      expect(t).toMatchObject({ status: "requested", fromCode: "WH-01", toCode: "TRP-01", interState: false, version: 1 });
      expect(t.number).toMatch(/^TRF-\d{6}$/);
      expect(await s.commerce.inventory.available(product.id, a)).toBe(whBefore); // a request moves nothing

      const both = await Promise.all([dispatchTransfer(deps(), { id: t.id, version: 1, note: "" }, "staff_1"), dispatchTransfer(deps(), { id: t.id, version: 1, note: "" }, "staff_2")]);
      expect(both.filter(Boolean)).toHaveLength(1);
      expect(await s.commerce.inventory.available(product.id, a)).toBe(whBefore - 3);
      expect(await level("TRP-01", a)).toBe(0);
      expect((await inTransitByLocation(s.transfers))["TRP-01"][`${product.id}::${a}`]).toBe(3);
      const m = await stockMatrix({ commerce: s.commerce, locations: s.locations, ledger: s.stock, transfers: s.transfers }, { search: product.id });
      expect(m.rows.find((r) => r.productId === product.id)!.inTransit["TRP-01"][a]).toBe(3);

      const done = both.find(Boolean)!;
      const r = await Promise.all([receiveTransfer(deps(), { id: t.id, version: done.version, received: [3, 2], note: "" }, "staff_3"), receiveTransfer(deps(), { id: t.id, version: done.version, received: [3, 2], note: "" }, "staff_3")]);
      expect(r.filter(Boolean)).toHaveLength(1);
      expect([await level("TRP-01", a), await level("TRP-01", b)]).toEqual([3, 2]);
      expect(await inTransitByLocation(s.transfers)).toEqual({});
      const hist = await s.stock.history("TRP-01", product.id, a);
      expect(hist[0]).toMatchObject({ reason: "transfer_in", delta: 3, note: `${t.number} from WH-01`, actor: "staff_3" });
    }, 30_000);

    it("INV-05: never takes units a checkout holds at WH-01, never below zero; a failed dispatch moves nothing", async () => {
      const free = await s.commerce.inventory.available(product.id, b);
      await s.commerce.inventory.reserve("trf-hold-test", [{ productId: product.id, size: b, quantity: free }], 60_000);
      const t = await createTransfer(deps(), { fromId: wh, toId: pune, lines: [{ productId: product.id, size: a, qty: 1 }, { productId: product.id, size: b, qty: 1 }], note: "" }, "x");
      await expect(dispatchTransfer(deps(), { id: t.id, version: 1, note: "" }, "x")).rejects.toMatchObject({ code: "below_zero" });
      expect((await s.transfers.get(t.id))!.status).toBe("requested");
      await s.commerce.inventory.release("trf-hold-test");
      expect(await s.commerce.inventory.available(product.id, b)).toBe(free); // line `a` was not taken either
      await cancelTransfer(deps(), { id: t.id, version: 1, note: "Not needed" }, "x");
      expect((await s.transfers.get(t.id))!.status).toBe("cancelled");
      await expect(dispatchTransfer(deps(), { id: t.id, version: 2, note: "" }, "x")).resolves.toBeNull();

      const big = await createTransfer(deps(), { fromId: pune, toId: goa, lines: [{ productId: product.id, size: a, qty: 50 }], note: "" }, "x");
      await expect(dispatchTransfer(deps(), { id: big.id, version: 1, note: "" }, "x")).rejects.toMatchObject({ code: "below_zero" });
    }, 30_000);

    it("INV-05: store → store across states; a short delivery is written off with a note; more than sent is refused", async () => {
      const t = await createTransfer(deps(), { fromId: pune, toId: goa, lines: [{ productId: product.id, size: a, qty: 3 }], note: "" }, "x");
      expect(t.interState).toBe(true);
      const sent = (await dispatchTransfer(deps(), { id: t.id, version: 1, note: "Courier AWB 123" }, "x"))!;
      expect(await level("TRP-01", a)).toBe(0);
      await expect(receiveTransfer(deps(), { id: t.id, version: sent.version, received: [4], note: "" }, "y")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(receiveTransfer(deps(), { id: t.id, version: sent.version, received: [2], note: "" }, "y")).rejects.toMatchObject({ code: "invalid_input" });
      const got = (await receiveTransfer(deps(), { id: t.id, version: sent.version, received: [2], note: "1 missing from the box, courier informed" }, "y"))!;
      expect(got.lines[0]).toMatchObject({ qty: 3, received: 2 });
      expect(got.events.at(-1)!.note).toMatch(/^1 short: /);
      expect([await level("TRP-01", a), await level("TRG-01", a)]).toEqual([0, 2]); // the missing unit is not returned to Pune
    }, 30_000);

    it("INV-05: bad requests are refused", async () => {
      const line = [{ productId: product.id, size: a, qty: 1 }];
      await expect(createTransfer(deps(), { fromId: pune, toId: pune, lines: line, note: "" }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(createTransfer(deps(), { fromId: pune, toId: goa, lines: [...line, ...line], note: "" }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(createTransfer(deps(), { fromId: pune, toId: goa, lines: [{ productId: product.id, size: "XXXL9", qty: 1 }], note: "" }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(createTransfer(deps(), { fromId: pune, toId: goa, lines: [{ productId: product.id, size: a, qty: 0 }], note: "" }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(createTransfer(deps(), { fromId: "loc_nope", toId: goa, lines: line, note: "" }, "x")).rejects.toMatchObject({ code: "invalid_input" });
      // Store → WH-01 works and lands in the online pool.
      await changeStoreStock({ commerce: s.commerce, locations: s.locations, ledger: s.stock }, { locationId: goa, productId: product.id, reason: "found", quantities: { [b]: 1 }, note: "Back room", requestId: crypto.randomUUID() }, "x");
      const before = await s.commerce.inventory.available(product.id, b);
      const back = await createTransfer(deps(), { fromId: goa, toId: wh, lines: [{ productId: product.id, size: b, qty: 1 }], note: "" }, "x");
      const sent = (await dispatchTransfer(deps(), { id: back.id, version: 1, note: "" }, "x"))!;
      await receiveTransfer(deps(), { id: back.id, version: sent.version, received: [1], note: "" }, "x");
      expect(await s.commerce.inventory.available(product.id, b)).toBe(before + 1);
    }, 30_000);
  });
}
