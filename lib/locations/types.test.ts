import { describe, expect, it } from "vitest";
import { emptyDraft, isPublicLocation, LocationInputError, locationSlug, normaliseBusinessPhone, parseLocationCode, parseLocationDraft } from "./types";

const valid = () => ({
  ...emptyDraft("store"),
  name: "Bandra West",
  status: "active",
  address: { line1: "Shop 4, Linking Road", line2: "", landmark: "", city: "Mumbai", state: "Maharashtra", pincode: "400050" },
  geo: { lat: 19.0596, lng: 72.8295 },
  showOnLocator: true,
});
const fieldsOf = (fn: () => unknown): Record<string, string> => {
  try {
    fn();
  } catch (e) {
    if (e instanceof LocationInputError) return e.fields;
    throw e;
  }
  return {};
};

describe("LOC-01 location validation", () => {
  it("accepts a valid store and trims / rounds what it keeps", () => {
    const d = parseLocationDraft({ ...valid(), name: "  Bandra West  ", geo: { lat: 19.05961234, lng: 72.82951234 }, email: "Bandra@Example.com" });
    expect(d).toMatchObject({ name: "Bandra West", geo: { lat: 19.059612, lng: 72.829512 }, email: "bandra@example.com" });
  });

  it("refuses unknown types, states, bad pincode, times and a pin outside India", () => {
    const f = fieldsOf(() =>
      parseLocationDraft({ ...valid(), type: "bunker", address: { ...valid().address, state: "Atlantis", pincode: "012345" }, hours: [{ open: "21:00", close: "10:00" }], geo: { lat: 51.5, lng: -0.12 } }),
    );
    expect(Object.keys(f)).toEqual(expect.arrayContaining(["type", "address.state", "address.pincode", "hours.0", "geo"]));
  });

  it("a warehouse is never public and never a counter", () => {
    const f = fieldsOf(() => parseLocationDraft({ ...valid(), type: "warehouse", capabilities: { ...valid().capabilities, sellsInStore: true } }));
    expect(f).toHaveProperty("showOnLocator");
    expect(f).toHaveProperty("capabilities.sellsInStore");
  });

  it("showing on the locator needs a map pin", () => {
    expect(fieldsOf(() => parseLocationDraft({ ...valid(), geo: null }))).toHaveProperty("geo");
  });

  it("only allow-listed amenities survive; control characters are stripped", () => {
    const d = parseLocationDraft({ ...valid(), amenities: ["parking", "parking", "<script>", "trial_rooms"], description: "Hi\u0000there" });
    expect(d.amenities).toEqual(["parking", "trial_rooms"]);
    expect(d.description).toBe("Hi there");
  });

  it("phones: mobile and landline with STD code become +91; WhatsApp must be a mobile", () => {
    expect(normaliseBusinessPhone("98765 43210")).toBe("+919876543210");
    expect(normaliseBusinessPhone("022-2640-1234")).toBe("+912226401234");
    expect(normaliseBusinessPhone("12345")).toBeNull();
    expect(fieldsOf(() => parseLocationDraft({ ...valid(), whatsapp: "022 2640 1234" }))).toHaveProperty("whatsapp");
  });

  it("codes and slugs", () => {
    expect(parseLocationCode(" mum-01 ")).toBe("MUM-01");
    expect(() => parseLocationCode("MUMBAI-1")).toThrow(LocationInputError);
    expect(locationSlug("Mumbai", "Bandra West!")).toBe("mumbai-bandra-west");
    // Lookalike letters can't make a different-looking URL.
    expect(locationSlug("Мumbai", "Bandra")).toBe("umbai-bandra");
  });

  it("isPublicLocation: only open / temporarily closed public types with a pin", () => {
    const l = { ...parseLocationDraft(valid()) };
    expect(isPublicLocation(l)).toBe(true);
    expect(isPublicLocation({ ...l, status: "planned" })).toBe(false);
    expect(isPublicLocation({ ...l, status: "temporarily_closed" })).toBe(true);
    expect(isPublicLocation({ ...l, type: "warehouse" })).toBe(false);
    expect(isPublicLocation({ ...l, showOnLocator: false })).toBe(false);
  });
});
