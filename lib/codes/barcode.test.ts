import { describe, expect, it } from "vitest";
import { barcodeFit } from "./label-types";
import { BarcodeError, barWidth, CODE128_PATTERNS, code128, code128Values, ean13, ean13Bits, ean13CheckDigit } from "./barcode";

describe("CODE-20 Code 128 (set B)", () => {
  it("the pattern table is well-formed: 107 unique symbols, 11 modules each (stop 13)", () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
    CODE128_PATTERNS.forEach((p, i) => expect([...p].reduce((n, d) => n + Number(d), 0), `value ${i}`).toBe(i === 106 ? 13 : 11));
  });

  it("every symbol obeys the Code 128 parity rule (bar modules even, space modules odd; elements 1–4 wide)", () => {
    // An independent check of the hand-entered table: a mistyped width almost always breaks the parity rule.
    CODE128_PATTERNS.forEach((p, i) => {
      const w = [...p].map(Number);
      expect(w.every((x) => x >= 1 && x <= 4), `value ${i}`).toBe(true);
      const bars = w.filter((_, j) => j % 2 === 0).reduce((a, b) => a + b, 0);
      const spaces = w.filter((_, j) => j % 2 === 1).reduce((a, b) => a + b, 0);
      expect(bars % 2, `value ${i} bars`).toBe(0);
      expect(spaces % 2, `value ${i} spaces`).toBe(1);
    });
    expect([CODE128_PATTERNS[103], CODE128_PATTERNS[104], CODE128_PATTERNS[105], CODE128_PATTERNS[106]]).toEqual(["211412", "211214", "211232", "2331112"]);
  });

  it("start B, data, modulo-103 checksum, stop — reference values", () => {
    // "A" = 33: checksum (104 + 33×1) mod 103 = 34.
    expect(code128Values("A")).toEqual([104, 33, 34, 106]);
    // "AH-M": 33, 40, 13, 45 → (104 + 33 + 80 + 39 + 180) mod 103 = 436 mod 103 = 24.
    expect(code128Values("AH-M")).toEqual([104, 33, 40, 13, 45, 24, 106]);
  });

  it("encodes every SKU character; width = 11 × (n + 3) + 2 modules; starts and ends dark", () => {
    const sku = "AH-HD-0042-BLK-M";
    const bars = code128(sku);
    expect(barWidth(bars)).toBe(11 * (sku.length + 3) + 2);
    expect(bars[0].dark).toBe(true);
    expect(bars.at(-1)!.dark).toBe(true);
    expect(() => code128("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-./:")).not.toThrow();
  });

  it("refuses empty, too long and non-ASCII input", () => {
    for (const bad of ["", "A".repeat(49), "AH–M", "ÄH", "A\u0000"]) expect(() => code128(bad), JSON.stringify(bad)).toThrow(BarcodeError);
  });
});

describe("CODE-21 EAN-13", () => {
  it("95 modules with guards; check digit verified", () => {
    expect(ean13CheckDigit("400638133393")).toBe(1);
    const bits = ean13Bits("4006381333931");
    expect(bits).toHaveLength(95);
    expect(bits.startsWith("101")).toBe(true);
    expect(bits.slice(45, 50)).toBe("01010");
    expect(bits.endsWith("101")).toBe(true);
    expect(barWidth(ean13("4006381333931"))).toBe(95);
    expect(() => ean13Bits("4006381333932")).toThrow(BarcodeError);
  });
});

describe("CODE-31 label fit (whole printer dots per bar)", () => {
  it("a 17-character size SKU: 300 dpi reads reliably; 203 dpi and the A4 65-up sheet get thin bars (warned)", () => {
    expect(barcodeFit(17, "bag-300")).toMatchObject({ reliable: true });
    expect(barcodeFit(17, "bag-300").moduleMm!).toBeCloseTo(0.169, 3);
    expect(barcodeFit(17, "bag-203")).toMatchObject({ reliable: false });
    expect(barcodeFit(17, "bag-203").moduleMm!).toBeCloseTo(0.125, 3);
    expect(barcodeFit(17, "a4-65").reliable).toBe(false);
    expect(barcodeFit(40, "bag-203").moduleMm).toBeNull(); // too long to print at all
  });
});
