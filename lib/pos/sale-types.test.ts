import { describe, expect, it } from "vitest";
import { amountInWords, billPrefix, CASH_LIMIT, gstinMatchesState, parseBag, parseTenders, SaleInputError, settle } from "./sale-types";

describe("POS-M1c sale rules", () => {
  it("POS-PAY-01: a cash bill rounds to the rupee and gives change", () => {
    const r = settle(104_950, parseTenders([{ type: "cash", tendered: 200_000 }]));
    expect(r).toMatchObject({ payable: 105_000, roundOff: 50, cashIn: 105_000 });
    expect(r.tenders[0]).toMatchObject({ type: "cash", amount: 105_000, tendered: 200_000, change: 95_000 });
    expect(settle(104_940, parseTenders([{ type: "cash", tendered: 200_000 }])).roundOff).toBe(-40);
  });

  it("POS-PAY-03/04: card exact (no rounding); split card + cash; card can't give change; must add up", () => {
    const card = (amount: number, rrn = "123456789012") => ({ type: "card", amount, rrn, approval: "A1B2C3", last4: "4242" });
    expect(settle(104_950, parseTenders([card(104_950)]))).toMatchObject({ payable: 104_950, roundOff: 0, cashIn: 0 });
    const split = settle(104_950, parseTenders([card(50_000), { type: "cash", tendered: 60_000 }]));
    expect(split).toMatchObject({ payable: 105_000, cashIn: 55_000 });
    expect(() => settle(104_950, parseTenders([card(110_000)]))).toThrow(SaleInputError);
    expect(() => settle(104_950, parseTenders([card(100_000)]))).toThrow(/add up/);
    expect(() => settle(104_950, parseTenders([card(50_000), { type: "cash", tendered: 10_000 }]))).toThrow(/Not enough cash/);
    expect(() => settle(105_000, parseTenders([card(105_000), { type: "cash", tendered: 10_000 }]))).toThrow(/remove the cash/);
  });

  it("POS-PAY-06: refuses ₹2,00,000+ in cash and bills above ₹2,00,000 (PAN not recorded yet)", () => {
    expect(() => settle(CASH_LIMIT, parseTenders([{ type: "cash", tendered: CASH_LIMIT }]))).toThrow(/269ST/);
    expect(() => settle(CASH_LIMIT + 100, parseTenders([{ type: "upi_edc", amount: CASH_LIMIT + 100, rrn: "123456789012" }]))).toThrow(/PAN/);
  });

  it("tenders: slips validated, full card numbers refused, no duplicates", () => {
    expect(() => parseTenders([{ type: "card", amount: 100, rrn: "1234", approval: "A1B2C3", last4: "4242" }])).toThrow(/RRN/);
    expect(() => parseTenders([{ type: "card", amount: 100, rrn: "123456789012", approval: "A1B2C3", last4: "4111111111111111" }])).toThrow(/last 4/);
    expect(() => parseTenders([{ type: "cash", tendered: 12_345 }])).toThrow(/whole rupees/);
    expect(() => parseTenders([{ type: "cash", tendered: 100 }, { type: "cash", tendered: 100 }])).toThrow(/One cash/);
    expect(() => parseTenders([{ type: "cheque", amount: 100 }])).toThrow(SaleInputError);
    expect(() => parseTenders([])).toThrow(SaleInputError);
  });

  it("bag: merges repeats; refuses bad shapes and quantities", () => {
    expect(parseBag([{ productId: "p1", size: "M", qty: 1 }, { productId: "p1", size: "M", qty: 2 }])).toEqual([{ productId: "p1", size: "M", qty: 3 }]);
    expect(() => parseBag([{ productId: "p1", size: "M", qty: 3 }, { productId: "p1", size: "M", qty: 3 }])).toThrow(/At most 5/);
    expect(() => parseBag([{ productId: "p1", size: "M", qty: 6 }])).toThrow(/1–5/);
    expect(() => parseBag([{ productId: "<script>", size: "M", qty: 1 }])).toThrow(SaleInputError);
    expect(() => parseBag("x")).toThrow(SaleInputError);
  });

  it("POS-BILL-01/02: series prefix, amount in words, GSTIN state", () => {
    expect(billPrefix("PUN-01")).toBe("PU01");
    expect(`${billPrefix("MUMB-12")}/2627/000001`.length).toBeLessThanOrEqual(16);
    expect(amountInWords(1_25_050_00)).toBe("Rupees One Lakh Twenty Five Thousand Fifty Only");
    expect(amountInWords(1_250_50)).toBe("Rupees One Thousand Two Hundred Fifty and Fifty Paise Only");
    expect(amountInWords(1_00_00_000_00)).toBe("Rupees One Crore Only");
    expect(gstinMatchesState("27ABCDE1234F1Z5", "Maharashtra")).toBe(true);
    expect(gstinMatchesState("29ABCDE1234F1Z5", "Maharashtra")).toBe(false);
  });
});
