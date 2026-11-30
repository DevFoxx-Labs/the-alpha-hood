import { beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_NOW } from "@/lib/commerce/mock/data";
import type { CatalogAdminDeps } from "@/lib/catalog/admin";
import { createMemoryMediaStore } from "@/lib/catalog/media";
import { seedDemoCatalog } from "@/lib/catalog/seed";
import { createMemoryCatalogStore } from "@/lib/catalog/store";
import { createMemoryReviewStore } from "@/lib/reviews/store";
import { getStyle, saveStyle, styleRows } from "@/lib/catalog/style";
import { buildColourSku, buildSizeSku, colourCode, normaliseSize, planCodeSync, styleNumberOf } from "./format";
import { normaliseCode, resolveCode } from "./resolve";

/** CODE-M0: formats, generation, locking, the code index and the one resolver. */
const now = new Date(MOCK_NOW);
let deps: CatalogAdminDeps;
beforeEach(async () => {
  const store = createMemoryCatalogStore();
  // The demo catalogue gives the category tree; its older SKUs (AH-TSH-002-JET…) aren't in the new format, so
  // generated style numbers start at 1.
  await seedDemoCatalog({ catalog: store, reviewStore: createMemoryReviewStore() }, () => {}, now);
  deps = { store, media: createMemoryMediaStore(), invalidate: vi.fn() };
});

const variant = (name: string, family: string, over: Record<string, unknown> = {}) => ({
  colour: { name, hex: "#111111" },
  colourFamily: family,
  price: 149_900,
  mrp: 199_900,
  sizes: [
    { label: "M", stock: 4 },
    { label: "XL", stock: 2 },
  ],
  photos: [],
  status: "draft",
  ...over,
});
const body = (variants: unknown[]) => ({
  baseTitle: "Alpha Hoodie",
  category: "hoodies",
  art: "hoodie",
  attributes: {},
  tags: [],
  description: "A heavyweight hoodie.",
  specs: [],
  sizeChart: "tops",
  legal: { manufacturer: "Test Manufacturer, Pune", countryOfOrigin: "India", netQuantity: "1 N (one piece)" },
  hsn: "6110",
  variants,
});

describe("CODE-01 formats", () => {
  it("builds AH-{TYPE}-{STYLE}-{COLOUR}-{SIZE}", () => {
    expect(buildColourSku("hoodies", 42, "black")).toBe("AH-HD-0042-BLK");
    expect(buildColourSku("t-shirts", 7, "black", 2)).toBe("AH-TS-0007-BL2");
    expect(buildColourSku("mystery", 1, "plaid")).toBe("AH-GN-0001-CLR");
    expect(buildSizeSku("AH-HD-0042-BLK", "M")).toBe("AH-HD-0042-BLK-M");
    expect([normaliseSize("UK 9"), normaliseSize("One size"), normaliseSize("3XL"), normaliseSize("32")]).toEqual(["UK9", "FS", "3XL", "32"]);
    expect(colourCode("navy", 3)).toBe("NV3");
    expect(styleNumberOf("AH-HD-0042-BLK")).toBe(42);
    expect(styleNumberOf("AH-TSH-002-JET")).toBeNull(); // an older, hand-made format stays as it is
  });
});

describe("CODE-02/03 generation and locking (one service for every save path)", () => {
  it("blank SKUs are generated; colours of one style share the style number; two blacks get BLK and BL2", async () => {
    const r = await saveStyle(deps, null, body([variant("Jet Black", "black"), variant("Charcoal Black", "black"), variant("Olive", "olive")]), now);
    const skus = r.records.map((x) => x.sku).sort();
    expect(skus).toEqual(["AH-HD-0001-BL2", "AH-HD-0001-BLK", "AH-HD-0001-OLV"]);
    const black = r.records.find((x) => x.sku === "AH-HD-0001-BLK")!;
    expect(black.sizes.map((s) => s.sku)).toEqual(["AH-HD-0001-BLK-M", "AH-HD-0001-BLK-XL"]);
    // The next style takes the next number.
    const r2 = await saveStyle(deps, null, { ...body([variant("Black", "black")]), baseTitle: "Zip Hoodie" }, now);
    expect(r2.records[0].sku).toBe("AH-HD-0002-BLK");
  });

  it("a stored size SKU is locked: blank keeps it, a different value is refused (422), a new size is generated", async () => {
    const { styleId } = await saveStyle(deps, null, body([variant("Black", "black")]), now);
    const s = (await getStyle(deps, styleId, true))!;
    const v = s.variants[0];
    const edit = (sizes: unknown[]) => ({ ...body([]), variants: [{ id: v.id, version: v.version, colour: v.colour, colourFamily: v.colourFamily, handle: v.handle, sku: v.sku, price: v.price, mrp: v.mrp, sizes, photos: [], status: v.status }] });
    await expect(saveStyle(deps, styleId, edit([{ label: "M", stock: 4, sku: "AH-HACKED-M" }, { label: "XL", stock: 2 }]), now)).rejects.toMatchObject({ code: "sku_locked", status: 422 });
    const kept = await saveStyle(deps, styleId, edit([{ label: "M", stock: 4 }, { label: "XL", stock: 2 }, { label: "L", stock: 1 }]), now);
    expect(kept.records[0].sizes.map((x) => x.sku)).toEqual(["AH-HD-0001-BLK-M", "AH-HD-0001-BLK-XL", "AH-HD-0001-BLK-L"]);
  });

  it("a removed size is retired (still resolves, never reused); a typed SKU of another product is refused", async () => {
    const { styleId } = await saveStyle(deps, null, body([variant("Black", "black")]), now);
    const s = (await getStyle(deps, styleId, true))!;
    const v = s.variants[0];
    await saveStyle(deps, styleId, { ...body([]), variants: [{ id: v.id, version: v.version, colour: v.colour, colourFamily: v.colourFamily, handle: v.handle, sku: v.sku, price: v.price, mrp: v.mrp, sizes: [{ label: "M", stock: 4 }], photos: [], status: v.status }] }, now);
    expect(await resolveCode(deps.store, "AH-HD-0001-BLK-XL")).toMatchObject({ kind: "retired", size: "XL" });
    await expect(saveStyle(deps, null, { ...body([variant("Grey", "grey", { sizes: [{ label: "M", stock: 1, sku: "AH-HD-0001-BLK-XL" }] })]), baseTitle: "Other" }, now)).rejects.toMatchObject({ status: 409 });
  });

  it("CODE-72: an exact code finds its style only", async () => {
    await saveStyle(deps, null, body([variant("Black", "black")]), now);
    await saveStyle(deps, null, { ...body([variant("Black", "black")]), baseTitle: "Zip Hoodie" }, now);
    const records = await deps.store.listRecords();
    expect(styleRows(records, new Map(), "AH-HD-0002-BLK-M", null).map((r) => r.title)).toEqual(["Zip Hoodie"]);
    // Text search still matches loosely ("alpha hoodie" = the first one; the demo catalogue has other hoodies).
    expect(styleRows(records, new Map(), "alpha hoodie", null).map((r) => r.title)).toEqual(["Alpha Hoodie"]);
  });
});

describe("CODE-10 resolver", () => {
  it("unit / colour / unknown, and our own QR path", async () => {
    await saveStyle(deps, null, body([variant("Black", "black")]), now);
    const env = { SITE_URL: "https://thealphahood.example" };
    expect(await resolveCode(deps.store, " ah-hd-0001-blk-m\r\n", env)).toMatchObject({ kind: "unit", size: "M", via: "size_sku" });
    expect(await resolveCode(deps.store, "]C0AH-HD-0001-BLK-XL", env)).toMatchObject({ kind: "unit", size: "XL" });
    expect(await resolveCode(deps.store, "AH-HD-0001-BLK", env)).toMatchObject({ kind: "colour" });
    expect(await resolveCode(deps.store, "https://thealphahood.example/q/AH-HD-0001-BLK-M", env)).toMatchObject({ kind: "unit", size: "M" });
    expect(await resolveCode(deps.store, "AH-NOPE-0000", env)).toEqual({ kind: "unknown", code: "AH-NOPE-0000" });
  });

  it("refuses foreign URLs, scripts, long and odd input (never fetched, never echoed raw)", () => {
    const env = { SITE_URL: "https://thealphahood.example" };
    for (const bad of ["https://evil.example/q/AH-HD-0001-BLK-M", "javascript:alert(1)", "<script>alert(1)</script>", "A".repeat(65), "file:///etc/passwd", "AH HD 0001", "", 42, null]) {
      expect(normaliseCode(bad, env), String(bad).slice(0, 30)).toBeNull();
    }
  });
});

describe("CODE-11 index plan", () => {
  it("codes are inserted, re-activated, retired — and a code of another product is a conflict", () => {
    const w = (code: string, size: string | null = null) => ({ code, kind: size ? ("size_sku" as const) : ("colour_sku" as const), productId: "p1", size });
    const p = planCodeSync([w("A"), w("A-M", "M")], [{ ...w("A-L", "L"), status: "active" }, { ...w("A-M", "M"), status: "retired" }], []);
    expect(p.insert.map((c) => c.code)).toEqual(["A"]);
    expect(p.update.map((c) => [c.code, c.status])).toEqual([["A-M", "active"]]);
    expect(p.retire).toEqual(["A-L"]);
    expect(planCodeSync([w("A")], [], [{ ...w("A"), productId: "p2", status: "retired" }]).conflict).toBe("A");
  });
});
