import { describe, expect, it } from "vitest";
import { ALERT_DEFAULTS, alertThreshold } from "./alerts";
import { parsePeriod } from "./reports";

describe("POS-RPT-04 alert thresholds and report periods", () => {
  it("defaults when unset or invalid; 0 = off; admin value otherwise", () => {
    expect(alertThreshold("void", {})).toBe(ALERT_DEFAULTS.void);
    expect(alertThreshold("void", { POS_ALERT_VOIDS_PER_DAY: "abc" })).toBe(ALERT_DEFAULTS.void);
    expect(alertThreshold("void", { POS_ALERT_VOIDS_PER_DAY: "-1" })).toBe(ALERT_DEFAULTS.void);
    expect(alertThreshold("void", { POS_ALERT_VOIDS_PER_DAY: "0" })).toBe(0);
    expect(alertThreshold("discount", { POS_ALERT_DISCOUNT_INR_PER_DAY: "5000" })).toBe(5000);
  });

  it("periods: last 7 days by default, swapped when reversed, at most 93 days, store code checked", () => {
    const now = new Date("2026-12-05T06:00:00Z");
    expect(parsePeriod({}, now)).toEqual({ storeCode: undefined, from: "2026-11-29", to: "2026-12-05" });
    expect(parsePeriod({ from: "2026-12-05", to: "2026-12-01" }, now)).toMatchObject({ from: "2026-12-01", to: "2026-12-05" });
    expect(parsePeriod({ from: "2025-01-01", to: "2026-12-05" }, now).from).toBe("2026-09-04");
    expect(parsePeriod({ store: "x' OR 1=1" }, now).storeCode).toBeUndefined();
    expect(parsePeriod({ store: "PUN-01" }, now).storeCode).toBe("PUN-01");
  });
});
