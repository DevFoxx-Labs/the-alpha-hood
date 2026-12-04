import { describe, expect, it } from "vitest";
import type { Product } from "@/lib/commerce/types";
import { applyHomepage, builtInContent, LOOKBOOK_AFTER_IDS, LOOKBOOK_IMAGES, parseHomepage, parseLookbook, placeLookbook } from "./homepage";
import { colourLinks, dropBadges, resolveLookbook, withBadges, type LookbookBlock } from "./lookbook";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "./mock-home";
import type { HomeBlock } from "./types";

/**
 * LB-M3 batch 1 (docs/alpha-hood-store-kit/LOOKBOOK.md §8): hotspots (B7), theme (A6), position (A8), shoot credit
 * (C5), drop claims (C3), colour swatches (B6). One test per abuse case.
 */
const base = builtInContent(MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE);
const look = (over: Record<string, unknown> = {}) => ({ image: LOOKBOOK_IMAGES[0], alt: "Black hoodie over cargos", productIds: ["p1", "p2"], href: null, ...over });
const valid = (over: Record<string, unknown> = {}) => ({ ...base.lookbook, looks: [look(), look({ image: LOOKBOOK_IMAGES[1], productIds: [] })], ...over });
const idx = (page: HomeBlock[], type: HomeBlock["type"]) => page.findIndex((b) => b.type === type);

describe("LB-B7 hotspots", () => {
  it("fractions 0–1, only this look's pieces, no prototype keys", () => {
    const h = (hotspots: unknown) => parseLookbook(valid({ looks: [look({ hotspots }), look()] })).looks[0].hotspots;
    expect(h({ p1: { x: 0.5, y: 0.3 } })).toEqual({ p1: { x: 0.5, y: 0.3 } });
    expect(h({})).toBeUndefined();
    expect(() => h({ p9: { x: 0.5, y: 0.3 } })).toThrow(/isn't in this look/);
    for (const bad of [{ x: -0.1, y: 0.5 }, { x: 0.5, y: 1.5 }, { x: "0.5", y: 0.5 }, { x: 0.5 }, { x: 0.5, y: 0.5, z: 1 }]) expect(() => h({ p1: bad }), JSON.stringify(bad)).toThrow();
    const raw = JSON.parse('{"__proto__": {"x": 0.1, "y": 0.1}}');
    const out = parseLookbook(valid({ looks: [look({ productIds: ["__proto__"], hotspots: raw }), look()] })).looks[0].hotspots!;
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe("LB-A6 theme + LB-C5 credit", () => {
  it("fixed lists only; defaults are not stored; credit is short plain text", () => {
    expect(parseLookbook(valid({ theme: { stage: "dark", font: "anton", speed: "slow" } })).theme).toEqual({ stage: "dark", font: "anton", speed: "slow" });
    expect(parseLookbook(valid({ theme: { stage: "light", font: "lexend", speed: "normal" } }))).not.toHaveProperty("theme");
    expect(parseLookbook(valid({ theme: { stage: "dark" } })).theme).toEqual({ stage: "dark", font: "lexend", speed: "normal" });
    for (const bad of [{ stage: "red" }, { font: "comic" }, { speed: 9 }, { stage: "dark", colour: "#f00" }]) expect(() => parseLookbook(valid({ theme: bad })), JSON.stringify(bad)).toThrow();
    expect(parseLookbook(valid({ credit: "Shot by Asha Rao · Mumbai" })).credit).toBe("Shot by Asha Rao · Mumbai");
    expect(parseLookbook(valid({ credit: "" }))).not.toHaveProperty("credit");
    expect(() => parseLookbook(valid({ credit: "x".repeat(81) }))).toThrow();
  });
});

describe("LB-A8 place on the page", () => {
  it("only this layout's own sections; unknown, other-layout or self ids are refused", () => {
    expect(parseLookbook(valid({ after: "hero" }), "x", LOOKBOOK_AFTER_IDS.store).after).toBe("hero");
    expect(() => parseLookbook(valid({ after: "spotlight-hoodie" }), "x", LOOKBOOK_AFTER_IDS.store)).toThrow(/from the list/);
    expect(() => parseLookbook(valid({ after: "lookbook" }), "x", LOOKBOOK_AFTER_IDS.store)).toThrow(/from the list/);
    expect(() => parseLookbook(valid({ after: "../x" }), "x", LOOKBOOK_AFTER_IDS.store)).toThrow(/from the list/);
    expect(parseHomepage({ drop: { lookbook: valid({ after: "spotlight-hoodie" }) } }, undefined).drop?.lookbook?.after).toBe("spotlight-hoodie");
    expect(() => parseHomepage({ lookbook: valid({ after: "spotlight-hoodie" }) }, undefined)).toThrow(/from the list/);
  });

  it("moves the lookbook right after the chosen section; a missing section keeps the built-in place", () => {
    const page = applyHomepage(MOCK_HOMEPAGE, { lookbook: parseLookbook(valid({ after: "hero" })) }, "store");
    expect(idx(page, "runway_lookbook")).toBe(page.findIndex((b) => b.id === "hero") + 1);
    expect(page).toHaveLength(MOCK_HOMEPAGE.length);
    const noHero = page.filter((b) => b.id !== "hero");
    expect(placeLookbook(noHero)).toBe(noHero);
    const drop = applyHomepage(MOCK_DROP_HOMEPAGE, { drop: { lookbook: parseLookbook(valid({ after: "spotlight-hoodie" }), "x", LOOKBOOK_AFTER_IDS.drop) } }, "drop");
    expect(drop[idx(drop, "runway_lookbook") - 1].id).toBe("spotlight-hoodie");
  });
});

describe("LB-C3 drop claims + LB-B6 colours on rail cards", () => {
  const product = (id: string, colours: Product["colours"] = []) => ({ id, handle: `h-${id}`, title: `Piece ${id}`, price: 129_900, sizes: [{ label: "M", stock: 9 }], images: [{ alt: "", art: "tee", colour: "#000" }], colours }) as unknown as Product;
  const block = { id: "lookbook-drop", type: "runway_lookbook", ...base.drop.lookbook, looks: [look({ hotspots: { p1: { x: 0.4, y: 0.3 } } }), look({ productIds: [] })] } as unknown as LookbookBlock;

  it("claims come only from the drop's spotlights (every colour), never invented", () => {
    const badges = dropBadges([
      { signedBy: "Alpha", editionSize: 100, productIds: ["p1", "p1-white"] },
      { signedBy: null, editionSize: null, productIds: ["p2"] },
      { signedBy: null, editionSize: 2500, productIds: ["p3"] },
    ]);
    expect(badges.get("p1")).toBe("Hand-signed · Edition of 100");
    expect(badges.get("p1-white")).toBe("Hand-signed · Edition of 100");
    expect(badges.has("p2")).toBe(false);
    expect(badges.get("p3")).toBe("Edition of 2,500");
    const looks = withBadges(resolveLookbook(block, new Map([["p1", product("p1")], ["p2", product("p2")]])), badges);
    expect(looks[0].pieces.map((p) => p.badge)).toEqual(["Hand-signed · Edition of 100", null]);
    expect(looks[0].pieces[0].hotspot).toEqual({ x: 0.4, y: 0.3 });
    expect(looks[0].pieces[1].hotspot).toBeNull();
  });

  it("swatches link to each colour's own page; bad handles / colours dropped; one colour = none", () => {
    expect(colourLinks(product("a", [{ name: "Black", hex: "#111111", handle: "tee-black" }, { name: "White", hex: "#ffffff", handle: "tee-white" }]))).toEqual([
      { name: "Black", hex: "#111111", href: "/products/tee-black" },
      { name: "White", hex: "#ffffff", href: "/products/tee-white" },
    ]);
    expect(colourLinks(product("a", [{ name: "Black", hex: "#111111", handle: "tee-black" }]))).toEqual([]);
    const evil = colourLinks(product("a", [{ name: "x", hex: "red;background:url(x)", handle: "tee-x" }, { name: "y", hex: "#000000", handle: "//evil.example" }, { name: "z", hex: "#000000", handle: "tee-z" }]));
    expect(evil).toEqual([]);
    const many = colourLinks(product("a", Array.from({ length: 9 }, (_, i) => ({ name: `C${i}`, hex: "#123456", handle: `tee-${i}` }))));
    expect(many).toHaveLength(5);
  });
});
