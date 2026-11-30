import { describe, expect, it } from "vitest";
import type { ProductCode } from "./format";
import { describeMismatch, MatchInputError, MAX_SCANS, matchScans, packScanRequired, returnScanRequired } from "./match";
import type { CodeIndex } from "./resolve";

/** CODE-41 / CODE-43: the one "do the scanned pieces match?" check (pack check and returns QC). */
const codes: ProductCode[] = [
  { code: "AH-HD-0001-BLK", kind: "colour_sku", productId: "p_black", size: null, status: "active" },
  { code: "AH-HD-0001-BLK-M", kind: "size_sku", productId: "p_black", size: "M", status: "active" },
  { code: "AH-HD-0001-BLK-L", kind: "size_sku", productId: "p_black", size: "L", status: "active" },
  { code: "AH-HD-0001-OLV-M", kind: "size_sku", productId: "p_olive", size: "M", status: "active" },
  { code: "AH-HD-0001-BLK-XL", kind: "size_sku", productId: "p_black", size: "XL", status: "retired" },
  { code: "4006381333931", kind: "gtin", productId: "p_black", size: "L", status: "active" },
];
const index: CodeIndex = { findCode: async (c) => codes.find((x) => x.code === c) ?? null };
const lines = [
  { lineId: "l1", productId: "p_black", size: "M", quantity: 2 },
  { lineId: "l2", productId: "p_black", size: "L", quantity: 1 },
];

describe("matchScans", () => {
  it("exact pieces in any order, any case, by SKU or GTIN → ok", async () => {
    const m = await matchScans(index, lines, ["ah-hd-0001-blk-m", "4006381333931", " AH-HD-0001-BLK-M\r\n"]);
    expect(m).toMatchObject({ ok: true, scanned: { l1: 2, l2: 1 }, missing: [], extra: [] });
  });

  it("wrong colour, wrong size, an extra piece, a colour code, a retired code and junk are all caught", async () => {
    const m = await matchScans(index, lines, ["AH-HD-0001-OLV-M", "AH-HD-0001-BLK-M", "AH-HD-0001-BLK-M", "AH-HD-0001-BLK-M", "AH-HD-0001-BLK", "AH-HD-0001-BLK-XL", "<img src=x>"]);
    expect(m.ok).toBe(false);
    expect(m.extra.map((x) => x.reason)).toEqual(["not_on_order", "too_many", "colour_code", "retired", "unknown"]);
    expect(m.missing).toEqual([{ lineId: "l2", expected: 1, scanned: 0 }]);
    expect(describeMismatch(m, (id) => (id === "l2" ? "Hoodie Black L" : id))).toContain("Hoodie Black L: 0 of 1 scanned");
  });

  it("the same unit on two lines fills them in turn; nothing scanned = all missing", async () => {
    const two = [
      { lineId: "a", productId: "p_black", size: "M", quantity: 1 },
      { lineId: "b", productId: "p_black", size: "M", quantity: 1 },
    ];
    expect((await matchScans(index, two, ["AH-HD-0001-BLK-M", "AH-HD-0001-BLK-M"])).ok).toBe(true);
    expect((await matchScans(index, lines, [])).missing).toHaveLength(2);
    expect((await matchScans(index, lines, "not an array")).ok).toBe(false);
  });

  it("refuses more than the scan cap", async () => {
    await expect(matchScans(index, lines, Array.from({ length: MAX_SCANS + 1 }, () => "AH-HD-0001-BLK-M"))).rejects.toBeInstanceOf(MatchInputError);
  });

  it("flags fail closed: on only for exactly \"true\"", () => {
    expect(packScanRequired({})).toBe(false);
    expect(packScanRequired({ PACK_SCAN_REQUIRED: "1" })).toBe(false);
    expect(packScanRequired({ PACK_SCAN_REQUIRED: "true" })).toBe(true);
    expect(returnScanRequired({ RETURN_SCAN_REQUIRED: "TRUE" })).toBe(false);
    expect(returnScanRequired({ RETURN_SCAN_REQUIRED: "true" })).toBe(true);
  });
});
