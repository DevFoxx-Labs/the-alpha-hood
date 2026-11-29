import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ cacheLife: () => undefined, cacheTag: () => undefined, revalidateTag: () => undefined }));

import { distanceKm, directionsUrl, formatTime, openState } from "./hours";
import { storeJsonLd, toPublicStore } from "./public";
import { emptyDraft, type Location, parseLocationDraft } from "./types";

const loc = (over: Partial<Location> = {}): Location => ({
  ...parseLocationDraft({
    ...emptyDraft("store"),
    name: "Bandra West",
    status: "active",
    address: { line1: "Shop 4, Linking Road", line2: "", landmark: "", city: "Mumbai", state: "Maharashtra", pincode: "400050" },
    geo: { lat: 19.0596, lng: 72.8295 },
    gstin: "27ABCDE1234F1Z5",
    email: "bandra@example.com",
    showOnLocator: true,
  }),
  id: "loc_0123456789abcdef0123",
  code: "MUM-01",
  slug: "mumbai-bandra-west",
  version: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});

describe("SL-10/11 public store projection", () => {
  it("never leaks GSTIN, email, code, id, safety stock or capabilities", () => {
    const p = toPublicStore(loc(), "2026-12-01")!;
    const json = JSON.stringify(p);
    for (const secret of ["27ABCDE1234F1Z5", "bandra@example.com", "MUM-01", "loc_0123", "safetyStock", "fulfilsOnline"]) expect(json).not.toContain(secret);
    expect(p).toMatchObject({ slug: "mumbai-bandra-west", name: "Bandra West", clickAndCollect: false });
  });

  it("warehouses, planned, closed and hidden locations are not public", () => {
    expect(toPublicStore(loc({ type: "warehouse", showOnLocator: false }), "2026-12-01")).toBeNull();
    expect(toPublicStore(loc({ status: "planned" }), "2026-12-01")).toBeNull();
    expect(toPublicStore(loc({ status: "closed" }), "2026-12-01")).toBeNull();
    expect(toPublicStore(loc({ showOnLocator: false }), "2026-12-01")).toBeNull();
    expect(toPublicStore(loc({ status: "temporarily_closed", reopensOn: "2026-12-20" }), "2026-12-01")).toMatchObject({ temporarilyClosed: true, reopensOn: "2026-12-20" });
  });

  it("past special days are dropped", () => {
    const p = toPublicStore(loc({ specialDays: [{ from: "2026-11-01", to: "2026-11-02", closed: true, hours: null, note: "Old" }, { from: "2026-12-25", to: "2026-12-25", closed: true, hours: null, note: "Xmas" }] }), "2026-12-01")!;
    expect(p.specialDays.map((d) => d.note)).toEqual(["Xmas"]);
  });

  it("ClothingStore JSON-LD has address, geo and hours", () => {
    const ld = storeJsonLd(toPublicStore(loc(), "2026-12-01")!, "https://example.in/stores/mumbai-bandra-west", "The Alpha Hood");
    expect(ld).toMatchObject({ "@type": "ClothingStore", address: { postalCode: "400050", addressCountry: "IN" }, geo: { latitude: 19.0596 } });
    expect(ld.openingHoursSpecification).toHaveLength(7);
  });
});

describe("SL-10 hours & distance", () => {
  const hours = Array.from({ length: 7 }, () => ({ open: "11:00", close: "21:00" }));
  // 2026-12-01 is a Tuesday. 10:00 IST = 04:30 UTC.
  it("open / closed in IST, not server time", () => {
    expect(openState(hours, [], new Date("2026-12-01T04:30:00Z"))).toEqual({ open: false, label: "Closed · opens 11 am" });
    expect(openState(hours, [], new Date("2026-12-01T06:00:00Z"))).toEqual({ open: true, label: "Open · closes 9 pm" });
    expect(openState(hours, [], new Date("2026-12-01T16:00:00Z")).label).toBe("Closed · opens tomorrow 11 am");
  });

  it("a special closed day wins over weekly hours", () => {
    const s = openState(hours, [{ from: "2026-12-01", to: "2026-12-01", closed: true, hours: null, note: "Stock take" }], new Date("2026-12-01T06:00:00Z"));
    expect(s).toEqual({ open: false, label: "Closed · Stock take · opens tomorrow 11 am" });
  });

  it("formats times and distances", () => {
    expect(formatTime("09:30")).toBe("9:30 am");
    expect(formatTime("12:00")).toBe("12 pm");
    expect(Math.round(distanceKm({ lat: 19.076, lng: 72.8777 }, { lat: 18.5204, lng: 73.8567 }))).toBe(120); // Mumbai → Pune
    expect(directionsUrl({ lat: 19.0596, lng: 72.8295 })).toBe("https://www.google.com/maps/dir/?api=1&destination=19.059600,72.829500");
  });
});
