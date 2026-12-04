import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogAdminDeps } from "@/lib/catalog/admin";
import { createMemoryMediaStore } from "@/lib/catalog/media";
import { seedDemoCatalog } from "@/lib/catalog/seed";
import { createMemoryCatalogStore } from "@/lib/catalog/store";
import { MOCK_NOW } from "@/lib/commerce/mock/data";
import type { Product } from "@/lib/commerce/types";
import { createMemoryReviewStore } from "@/lib/reviews/store";
import { applyHomepage, builtInContent, LOOKBOOK_IMAGES, mediaIdsOf, parseHomepage, parseLookbook, productIdsOf } from "./homepage";
import { homepageView, saveHomepage } from "./homepage-admin";
import { resolveLookbook, stockLine, type LookbookBlock } from "./lookbook";
import { pieceWarning } from "./lookbook-admin";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "./mock-home";
import type { HomeBlock } from "./types";

/**
 * Runway lookbook (Admin → Homepage → Runway lookbook, block `runway_lookbook`), one test per abuse case: images from
 * other hosts, script / open-redirect links, client-sent prices, unknown products, too many looks or pieces.
 */
const PHOTO = `med_${"c".repeat(32)}`;
const JPEG = `med_${"e".repeat(32)}`;
const base = builtInContent(MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE);
const lookbookIn = (page: HomeBlock[]) => page.find((b): b is LookbookBlock => b.type === "runway_lookbook");
const look = (over: Record<string, unknown> = {}) => ({ image: LOOKBOOK_IMAGES[0], alt: "Black hoodie over cargos", productIds: [], href: null, ...over });
const valid = (over: Record<string, unknown> = {}) => ({ ...base.lookbook, looks: [look(), look({ image: LOOKBOOK_IMAGES[1] })], ...over });

let deps: CatalogAdminDeps;
beforeEach(async () => {
  const store = createMemoryCatalogStore();
  await seedDemoCatalog({ catalog: store, reviewStore: createMemoryReviewStore() }, () => {}, new Date(MOCK_NOW));
  const media = createMemoryMediaStore();
  await media.save({ id: PHOTO, type: "image/png", width: 600, height: 1200, bytes: new Uint8Array(), createdAt: new Date(MOCK_NOW).toISOString(), createdBy: "stf_test" });
  await media.save({ id: JPEG, type: "image/jpeg", width: 1920, height: 840, bytes: new Uint8Array(), createdAt: new Date(MOCK_NOW).toISOString(), createdBy: "stf_test" });
  deps = { store, media, invalidate: vi.fn<() => void>() };
});

describe("runway lookbook: built-in + per layout", () => {
  it("is built into both layouts with the placeholder looks, and the built-in validates", () => {
    expect(lookbookIn(MOCK_HOMEPAGE)?.looks).toHaveLength(6);
    expect(lookbookIn(MOCK_DROP_HOMEPAGE)?.looks).toHaveLength(6);
    expect(base.lookbook).toMatchObject({ enabled: true, rail: true, railImage: "product" });
    expect(base.drop.lookbook.enabled).toBe(true);
    expect(parseLookbook(base.lookbook)).toEqual(base.lookbook);
    expect(parseLookbook(base.drop.lookbook)).toEqual(base.drop.lookbook);
  });

  it("switched off → gone from that layout only", () => {
    const content = { lookbook: { ...base.lookbook, enabled: false } };
    expect(lookbookIn(applyHomepage(MOCK_HOMEPAGE, content, "store"))).toBeUndefined();
    expect(lookbookIn(applyHomepage(MOCK_DROP_HOMEPAGE, content, "drop"))).toBeDefined();
    const dropOff = { drop: { lookbook: { ...base.drop.lookbook, enabled: false } } };
    expect(lookbookIn(applyHomepage(MOCK_DROP_HOMEPAGE, dropOff, "drop"))).toBeUndefined();
    expect(lookbookIn(applyHomepage(MOCK_HOMEPAGE, dropOff, "store"))).toBeDefined();
  });

  it("customised → admin title, looks and rail settings in the built-in place", () => {
    const lb = parseLookbook(valid({ title: "Autumn Winter 2026", rail: false, railImage: "look", firstNumber: 21 }));
    const page = applyHomepage(MOCK_HOMEPAGE, { lookbook: lb }, "store");
    expect(lookbookIn(page)).toMatchObject({ id: "lookbook", title: "Autumn Winter 2026", rail: false, railImage: "look", firstNumber: 21 });
    expect(lookbookIn(page)?.looks).toHaveLength(2);
    expect(page.findIndex((b) => b.type === "runway_lookbook")).toBe(MOCK_HOMEPAGE.findIndex((b) => b.type === "runway_lookbook"));
    expect(mediaIdsOf({ drop: { lookbook: parseLookbook(valid({ looks: [look({ image: `/api/media/${PHOTO}` }), look()] })) } })).toEqual([PHOTO]);
  });
});

describe("runway lookbook: validation (server side)", () => {
  it("images: an uploaded photo or a built-in look only — no other host, path or mascot image", () => {
    for (const bad of ["https://evil.example/look.png", "//evil.example/x.png", "/demo/lookbook/../../.env", "/mascot/alpha-01-hero-stance.webp", "javascript:alert(1)", "", null]) {
      expect(() => parseLookbook(valid({ looks: [look({ image: bad }), look()] })), String(bad)).toThrow(/cut-out/);
    }
    expect(parseLookbook(valid({ looks: [look({ image: `/api/media/${PHOTO}` }), look()] })).looks[0].image).toBe(`/api/media/${PHOTO}`);
  });

  it("button link: same-site path only", () => {
    for (const bad of ["javascript:alert(1)", "https://evil.example", "//evil.example", "/\\evil.example"]) {
      expect(() => parseLookbook(valid({ looks: [look({ href: bad }), look()] })), bad).toThrow();
    }
    expect(parseLookbook(valid({ looks: [look({ href: "/collections/autumn" }), look({ href: "" })] })).looks.map((l) => l.href)).toEqual(["/collections/autumn", null]);
  });

  it("no client prices / names / unknown fields; limits on looks, pieces and numbers", () => {
    expect(() => parseLookbook(valid({ looks: [look({ price: 1 }), look()] }))).toThrow();
    expect(() => parseLookbook(valid({ looks: [look({ products: [{ name: "x", price: "₹1" }] }), look()] }))).toThrow();
    expect(() => parseLookbook(valid({ loop: true }))).toThrow();
    expect(() => parseLookbook(valid({ looks: [look()] }))).toThrow(/2–8 looks/);
    expect(() => parseLookbook(valid({ looks: Array.from({ length: 9 }, () => look()) }))).toThrow(/2–8 looks/);
    expect(() => parseLookbook(valid({ looks: [look({ productIds: ["a", "b", "c", "d", "e"] }), look()] }))).toThrow(/up to 4/);
    expect(() => parseLookbook(valid({ looks: [look({ productIds: ["a", "a"] }), look()] }))).toThrow(/twice/);
    expect(() => parseLookbook(valid({ looks: [look({ productIds: ["../x"] }), look()] }))).toThrow(/invalid/);
    for (const n of [0, 1.5, 1000, "1", null]) expect(() => parseLookbook(valid({ firstNumber: n })), String(n)).toThrow(/first look number/);
    expect(() => parseLookbook(valid({ railImage: "url" }))).toThrow(/rail cards/);
    expect(() => parseLookbook(valid({ title: "" }))).toThrow();
    expect(() => parseLookbook(valid({ looks: [look({ alt: "" }), look()] }))).toThrow(/description/);
  });

  it("picked products are checked against the catalogue (productIdsOf covers both layouts)", () => {
    const c = parseHomepage({ lookbook: valid({ looks: [look({ productIds: ["p1"] }), look()] }), drop: { lookbook: valid({ looks: [look({ productIds: ["p2"] }), look()] }) } }, undefined);
    expect(productIdsOf(c)).toEqual(expect.arrayContaining(["p1", "p2"]));
  });
});

describe("LB-C1 model line", () => {
  it("both parts or neither; plain characters only", () => {
    const m = (model: unknown) => parseLookbook(valid({ looks: [look({ model }), look()] })).looks[0].model;
    expect(m({ height: "6'0\"", size: "M" })).toEqual({ height: "6'0\"", size: "M" });
    expect(m({ height: "183 cm", size: "32x34" })).toEqual({ height: "183 cm", size: "32x34" });
    expect(m({ height: "", size: "" })).toBeNull();
    expect(m(null)).toBeNull();
    expect(() => m({ height: "6'0\"", size: "" })).toThrow(/size the model wears/);
    expect(() => m({ height: "", size: "M" })).toThrow(/height/);
    for (const bad of ["<b>6ft</b>", "tall", "6'0\" ".repeat(4)]) expect(() => m({ height: bad, size: "M" }), bad).toThrow(/height/);
    expect(() => m({ height: "6'0\"", size: "M<script>" })).toThrow(/size/);
    expect(() => m({ height: "6'0\"", size: "M", weight: "70" })).toThrow();
  });
});

describe("LB-A3 a lookbook figure must be a real cut-out at save", () => {
  it("refuses an uploaded JPEG (e.g. a hero photo id sent by a tampered client)", async () => {
    const v = await homepageView(deps);
    await expect(saveHomepage(deps, { revision: v.revision, lookbook: valid({ looks: [look({ image: `/api/media/${JPEG}` }), look()] }) })).rejects.toThrow(/cut-out/);
    await expect(saveHomepage(deps, { revision: v.revision, drop: { lookbook: valid({ looks: [look({ image: `/api/media/${JPEG}` }), look()] }) } })).rejects.toThrow(/cut-out/);
    await expect(saveHomepage(deps, { revision: v.revision, lookbook: valid({ looks: [look({ image: `/api/media/${PHOTO}` }), look()] }) })).resolves.toBeDefined();
  });
});

describe("LB-A10 stock warnings in the editor", () => {
  const c = (over: Record<string, unknown> = {}) => [{ id: "p1", status: "active", soldOutHold: false, sizes: [{ label: "M", stock: 5 }], ...over }];
  it("says what the store will show", () => {
    expect(pieceWarning("p1", undefined)).toEqual({ label: "Save to see stock", tone: "neutral" });
    expect(pieceWarning("p1", c())).toEqual({ label: "In stock · 5", tone: "success" });
    expect(pieceWarning("p1", c({ sizes: [{ label: "M", stock: 2 }, { label: "L", stock: -4 }] }))).toEqual({ label: "Only 2 left", tone: "warning" });
    expect(pieceWarning("p1", c({ sizes: [{ label: "M", stock: 0 }] }))).toMatchObject({ label: "Sold out", tone: "danger" });
    expect(pieceWarning("p1", c({ soldOutHold: true }))).toMatchObject({ label: "Shown as sold out" });
    expect(pieceWarning("p1", c({ status: "archived" })).tone).toBe("danger");
    expect(pieceWarning("p1", c({ status: "draft" })).label).toMatch(/Draft/);
  });
});

describe("runway lookbook: saving", () => {
  it("per layout, kept when left out, null back to built-in; unknown products and missing photos refused", async () => {
    let v = await homepageView(deps);
    expect(v.lookbookImages).toEqual(LOOKBOOK_IMAGES);
    const [first] = await deps.store.listRecords();
    const r = await saveHomepage(deps, { revision: v.revision, lookbook: valid({ looks: [look({ productIds: [first.id] }), look()] }), drop: { lookbook: { ...v.builtIn.drop.lookbook, enabled: false } } });
    expect(r.summary).toMatchObject({ lookbook: 2, dropLookbook: 0 });
    v = await homepageView(deps);
    expect(v.content.lookbook?.looks[0].productIds).toEqual([first.id]);
    expect(v.productTitles[first.id]).toBe(first.title);
    await saveHomepage(deps, { revision: v.revision, film: { ...v.builtIn.film, enabled: false } });
    v = await homepageView(deps);
    expect(v.content.lookbook?.looks).toHaveLength(2); // parts left out keep what is stored
    await expect(saveHomepage(deps, { revision: v.revision, lookbook: valid({ looks: [look({ productIds: ["nope"] }), look()] }) })).rejects.toThrow(/isn't in the catalogue/);
    await expect(saveHomepage(deps, { revision: v.revision, lookbook: valid({ looks: [look({ image: `/api/media/med_${"d".repeat(32)}` }), look()] }) })).rejects.toThrow(/wasn't found/);
    await saveHomepage(deps, { revision: v.revision, lookbook: null, drop: { lookbook: null } });
    v = await homepageView(deps);
    expect(v.content.lookbook).toBeUndefined();
    expect(v.content.drop?.lookbook).toBeUndefined();
  });
});

describe("runway lookbook: storefront pieces", () => {
  const product = (id: string, price: number, url?: string, stock = 10) => ({ id, handle: `h-${id}`, title: `Piece ${id}`, price, sizes: [{ label: "M", stock }], images: [{ url, alt: "", art: "tee", colour: "#000" }] }) as unknown as Product;
  const block = (over: Partial<LookbookBlock> = {}): LookbookBlock => ({ id: "lookbook", type: "runway_lookbook", ...base.lookbook, looks: [look({ productIds: ["a", "gone", "b"] }), look()], ...over }) as LookbookBlock;
  const byId = new Map([
    ["a", product("a", 129_900, "/api/media/med_a")],
    ["b", product("b", 99_950)],
  ]);

  it("names, prices (server-formatted paise) and links come from the catalogue, in the admin's order; gone picks drop out", () => {
    const [first] = resolveLookbook(block(), byId);
    expect(first.pieces.map((p) => ({ ...p, product: undefined }))).toEqual([
      { id: "a", name: "Piece a", price: "₹1,299", href: "/products/h-a", image: "/api/media/med_a", crop: null, left: 10, stock: null, rating: null, badge: null, colours: [], hotspot: null, product: undefined },
      { id: "b", name: "Piece b", price: "₹999.50", href: "/products/h-b", image: null, crop: null, left: 10, stock: null, rating: null, badge: null, colours: [], hotspot: null, product: undefined },
    ]);
    expect(first.pieces[0].product).toBe(byId.get("a"));
    expect(first.href).toBe("/products/h-a"); // no button link → the first piece
  });

  it("button link wins; no pieces and no link → no button; 'look' crops ignore product photos", () => {
    const looks = resolveLookbook(block({ railImage: "look", looks: [look({ productIds: ["a"], href: "/collections/autumn" }), look()] }), byId);
    expect(looks[0].href).toBe("/collections/autumn");
    expect(looks[0].pieces[0].image).toBeNull();
    expect(looks[1]).toMatchObject({ href: null, pieces: [] });
  });

  it("LB-B5 stock lines from real stock; LB-C1 model line", () => {
    expect(stockLine(0)).toEqual({ label: "Sold out · Notify me", tone: "muted" });
    expect(stockLine(3)).toEqual({ label: "Only 3 left", tone: "urgent" });
    expect(stockLine(4)).toBeNull();
    const low = new Map([["a", product("a", 100, undefined, 2)], ["b", product("b", 100, undefined, 0)]]);
    const [l] = resolveLookbook(block({ looks: [look({ productIds: ["a", "b"], model: { height: "6'0\"", size: "M" } }), look()] } as Partial<LookbookBlock>), low);
    expect(l.pieces.map((p) => p.stock?.label)).toEqual(["Only 2 left", "Sold out · Notify me"]);
    expect(l.model).toBe("Model is 6'0\" · wears M");
    expect(resolveLookbook(block(), byId)[1].model).toBeNull();
  });

  it("demo pool only fills looks the admin left empty", () => {
    const pool = [product("p1", 100), product("p2", 200), product("p3", 300)];
    const looks = resolveLookbook(block(), byId, pool);
    expect(looks[0].pieces.map((p) => p.id)).toEqual(["a", "b"]);
    expect(looks[1].pieces.map((p) => p.id)).toEqual(["p3", "p1"]);
  });
});
