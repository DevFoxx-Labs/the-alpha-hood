import { describe, expect, it } from "vitest";
import { financialYear } from "./lifecycle";
import { CREDIT_NOTE_SERIES, DOCUMENT_NUMBER_MAX, DocumentSeriesError, formatDocumentNumber, fyCode, ONLINE_INVOICE_SERIES, seriesCounter } from "./document-series";
import { createMemoryOrderStore } from "./store";

describe("BILL-02 GST document series", () => {
  it("formats every series within 16 characters (CGST Rule 46(b))", () => {
    expect(formatDocumentNumber(ONLINE_INVOICE_SERIES, "2026-27", 1)).toBe("INV/2627/000001");
    expect(formatDocumentNumber(CREDIT_NOTE_SERIES, "2026-27", 42)).toBe("CN/2627/000042");
    // The longest allowed: a 4-character store prefix and the last number of the year.
    const longest = formatDocumentNumber("MUM1", "2099-00", 999_999);
    expect(longest).toBe("MUM1/9900/999999");
    expect(longest.length).toBe(DOCUMENT_NUMBER_MAX);
  });

  it("refuses prefixes, years and numbers that would break the rule", () => {
    for (const bad of ["MUMBA", "1INV", "in", "I", "IN/V", "INV "]) expect(() => formatDocumentNumber(bad, "2026-27", 1)).toThrow(DocumentSeriesError);
    expect(() => formatDocumentNumber("INV", "2026", 1)).toThrow(DocumentSeriesError);
    expect(() => formatDocumentNumber("INV", "2026-27", 0)).toThrow(DocumentSeriesError);
    expect(() => formatDocumentNumber("INV", "2026-27", 1_000_000)).toThrow(DocumentSeriesError);
    expect(() => formatDocumentNumber("INV", "2026-27", 1.5)).toThrow(DocumentSeriesError);
  });

  it("financial year → 4 digits; each prefix + year has its own counter", () => {
    expect(fyCode(financialYear(new Date("2026-03-31T18:31:00Z")))).toBe("2627"); // 1 Apr 2026 IST
    expect(fyCode(financialYear(new Date("2026-03-31T18:00:00Z")))).toBe("2526");
    expect(seriesCounter("INV", "2026-27")).toBe("doc:INV:2627");
    expect(seriesCounter("CN", "2026-27")).not.toBe(seriesCounter("INV", "2026-27"));
  });

  it("series are independent and consecutive (memory store; databases in money-contract)", async () => {
    const s = createMemoryOrderStore();
    expect(await s.nextDocumentNumber("INV", "2026-27")).toBe("INV/2627/000001");
    expect(await s.nextDocumentNumber("CN", "2026-27")).toBe("CN/2627/000001");
    expect(await s.nextDocumentNumber("INV", "2026-27")).toBe("INV/2627/000002");
    expect(await s.nextDocumentNumber("INV", "2027-28")).toBe("INV/2728/000001");
    await expect(s.nextDocumentNumber("TOOLONG", "2026-27")).rejects.toThrow(DocumentSeriesError);
  });
});
