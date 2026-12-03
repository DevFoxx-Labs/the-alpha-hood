import { describe, expect, it } from "vitest";
import { computeManual, DiscountInputError, parseAdjustments } from "./discounts";

const lines = [
  { lineId: "0", productId: "p1", size: "M", qty: 2, unitPrice: 100_000, value: 200_000 },
  { lineId: "1", productId: "p2", size: "L", qty: 1, unitPrice: 50_000, value: 50_000 },
];

describe("POS-SALE-05 manual discounts", () => {
  it("parses only known shapes: a reason from the list, sane values, one per item, one for the bag", () => {
    expect(parseAdjustments(undefined)).toEqual([]);
    expect(() => parseAdjustments([{ scope: "bag", kind: "percent", value: 500 }])).toThrow(/reason/);
    expect(() => parseAdjustments([{ scope: "bag", kind: "percent", value: 9_500, reason: "regular" }])).toThrow(/90%/);
    expect(() => parseAdjustments([{ scope: "bag", kind: "amount", value: 150, reason: "regular" }])).toThrow(/whole rupees/);
    expect(() => parseAdjustments([{ scope: "bag", kind: "price", value: 100, reason: "regular" }])).toThrow(/per item/);
    expect(() => parseAdjustments([{ scope: "bag", kind: "percent", value: 100, reason: "regular" }, { scope: "bag", kind: "amount", value: 100, reason: "regular" }])).toThrow(/One discount on the whole bag/);
    expect(() => parseAdjustments([{ scope: "line", productId: "p1", size: "M", kind: "amount", value: 100, reason: "regular" }, { scope: "line", productId: "p1", size: "M", kind: "amount", value: 100, reason: "regular" }])).toThrow(/One discount per item/);
    expect(() => parseAdjustments([{ scope: "line", productId: "p1", size: "M", kind: "amount", value: 100, reason: "free text" }])).toThrow(DiscountInputError);
  });

  it("line % / ₹ / new price, then the bag share split by value; share in basis points", () => {
    const r = computeManual(lines, parseAdjustments([
      { scope: "line", productId: "p1", size: "M", kind: "percent", value: 1_000, reason: "display" }, // 10% of 2,000 = 200
      { scope: "bag", kind: "amount", value: 10_000, reason: "regular" }, // ₹100 over 1,800 + 500
    ]));
    expect(r.perLine["0"] + r.perLine["1"]).toBe(20_000 + 10_000);
    expect(r.perLine["0"]).toBe(20_000 + Math.floor((10_000 * 180_000) / 230_000));
    expect(r).toMatchObject({ total: 30_000, base: 250_000, shareBp: 1_200, override: false });
    const o = computeManual(lines, parseAdjustments([{ scope: "line", productId: "p2", size: "L", kind: "price", value: 40_000, reason: "price_match" }]));
    expect(o).toMatchObject({ total: 10_000, override: true });
  });

  it("never more than the line / bag, never a higher price, never an item that isn't in the bag", () => {
    expect(() => computeManual(lines, parseAdjustments([{ scope: "line", productId: "p2", size: "L", kind: "amount", value: 60_000, reason: "damaged" }]))).toThrow(/more than the item/);
    expect(() => computeManual(lines, parseAdjustments([{ scope: "line", productId: "p2", size: "L", kind: "price", value: 60_000, reason: "damaged" }]))).toThrow(/only be lower/);
    expect(() => computeManual(lines, parseAdjustments([{ scope: "bag", kind: "amount", value: 300_000, reason: "damaged" }]))).toThrow(/more than the bag/);
    expect(() => computeManual(lines, parseAdjustments([{ scope: "line", productId: "zz", size: "M", kind: "amount", value: 100, reason: "damaged" }]))).toThrow(/isn't in the bag/);
  });
});
