import { beforeEach, describe, expect, it } from "vitest";
import { POST as eventsPOST } from "@/app/api/lookbook/events/route";
import type { Product } from "@/lib/commerce/types";
import { rateLimiter } from "@/lib/http/rate-limit";
import { NOTICES } from "@/lib/legal";
import { MIN_REVIEWS_FOR_CHIP, ratingChip } from "@/lib/reviews/chip";
import { applyHomepage, builtInContent, LOOKBOOK_IMAGES, parseLookbook } from "./homepage";
import { lookIndexFromParam, lookKey, resolveLookbook, type LookbookBlock } from "./lookbook";
import { LOOKBOOK_EVENT_KINDS, lookbookStats, parseLookbookEvent, resolveLookbookCounts } from "./lookbook-stats";
import { deviceClass, liveBlocks } from "./schedule";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "./mock-home";
import type { HomeBlock } from "./types";

/**
 * LB-M2 (docs/alpha-hood-store-kit/LOOKBOOK.md): crop per piece (A2), look name + note (A5), schedule + devices (A7),
 * share links (D1), look counts with consent only (D4), rating chips (C2). One test per abuse case.
 */
const base = builtInContent(MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE);
const look = (over: Record<string, unknown> = {}) => ({ image: LOOKBOOK_IMAGES[0], alt: "Black hoodie over cargos", productIds: ["p1", "p2"], href: null, ...over });
const valid = (over: Record<string, unknown> = {}) => ({ ...base.lookbook, looks: [look(), look({ image: LOOKBOOK_IMAGES[1], productIds: [] })], ...over });
const lookbookIn = (page: HomeBlock[]) => page.find((b): b is LookbookBlock => b.type === "runway_lookbook");

describe("LB-A2 crop per piece", () => {
  it("fractions 0–1, top above bottom by ≥ 10%, only for this look's pieces; x defaults to the middle", () => {
    const c = (crops: unknown) => parseLookbook(valid({ looks: [look({ crops }), look()] })).looks[0].crops;
    expect(c({ p1: { top: 0, bottom: 0.55, x: 0.4 } })).toEqual({ p1: { top: 0, bottom: 0.55, x: 0.4 } });
    expect(c({ p2: { top: 0.5, bottom: 1 } })).toEqual({ p2: { top: 0.5, bottom: 1, x: 0.5 } });
    expect(c({})).toBeUndefined();
    expect(c(null)).toBeUndefined();
    expect(() => c({ p3: { top: 0, bottom: 1 } })).toThrow(/isn't in this look/);
    for (const bad of [{ top: 0.5, bottom: 0.55 }, { top: 0.6, bottom: 0.2 }, { top: -0.1, bottom: 1 }, { top: 0, bottom: 1.2 }, { top: "0", bottom: 1 }, { top: 0, bottom: 1, x: 2 }]) {
      expect(() => c({ p1: bad }), JSON.stringify(bad)).toThrow(/crop/);
    }
    expect(() => c({ p1: { top: 0, bottom: 1, scale: 2 } })).toThrow();
  });

  it("a '__proto__' key can't change any prototype", () => {
    const raw = JSON.parse('{"__proto__": {"top": 0, "bottom": 1}}');
    expect(() => parseLookbook(valid({ looks: [look({ productIds: ["__proto__"], crops: raw }), look()] }))).not.toThrow();
    const crops = parseLookbook(valid({ looks: [look({ productIds: ["__proto__"], crops: raw }), look()] })).looks[0].crops!;
    expect(Object.getPrototypeOf(crops)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).top).toBeUndefined();
  });
});

describe("LB-A5 look name + styling note", () => {
  it("optional plain text with limits; empty is dropped", () => {
    const l = parseLookbook(valid({ looks: [look({ name: "Street Uniform", story: "Oversized hoodie over wide cargos." }), look({ name: "", story: "" })] })).looks;
    expect(l[0]).toMatchObject({ name: "Street Uniform", story: "Oversized hoodie over wide cargos." });
    expect(l[1]).not.toHaveProperty("name");
    expect(l[1]).not.toHaveProperty("story");
    expect(() => parseLookbook(valid({ looks: [look({ name: "x".repeat(41) }), look()] }))).toThrow();
    expect(() => parseLookbook(valid({ looks: [look({ story: "x".repeat(161) }), look()] }))).toThrow();
  });
});

describe("LB-A7 schedule + devices", () => {
  it("validated like hero slides and applied by the existing schedule (per layout)", () => {
    const lb = parseLookbook(valid({ startsAt: "2026-12-10T00:00:00.000Z", endsAt: "2026-12-20T00:00:00.000Z", devices: ["mobile"] }));
    expect(lb).toMatchObject({ startsAt: "2026-12-10T00:00:00.000Z", endsAt: "2026-12-20T00:00:00.000Z", devices: ["mobile"] });
    const page = applyHomepage(MOCK_HOMEPAGE, { lookbook: lb }, "store");
    expect(lookbookIn(liveBlocks(page, new Date("2026-12-05T00:00:00Z")))).toBeUndefined();
    expect(lookbookIn(liveBlocks(page, new Date("2026-12-15T00:00:00Z")))).toBeDefined();
    expect(lookbookIn(liveBlocks(page, new Date("2026-12-20T00:00:00Z")))).toBeUndefined();
    expect(deviceClass(lookbookIn(page)!.devices)).toBe("lg:hidden");
    // The drop's lookbook is untouched.
    expect(lookbookIn(liveBlocks(applyHomepage(MOCK_DROP_HOMEPAGE, { lookbook: lb }, "drop"), new Date("2026-12-05T00:00:00Z")))).toBeDefined();
    expect(parseLookbook(valid({ devices: ["mobile", "desktop"] }))).not.toHaveProperty("devices");
  });

  it("refuses bad dates, an end before the start and unknown devices", () => {
    expect(() => parseLookbook(valid({ startsAt: "soon" }))).toThrow(/valid date/);
    expect(() => parseLookbook(valid({ startsAt: "2026-12-20T00:00:00Z", endsAt: "2026-12-10T00:00:00Z" }))).toThrow(/after the start/);
    for (const d of [[], ["tv"], ["mobile", "mobile"], "mobile"]) expect(() => parseLookbook(valid({ devices: d })), JSON.stringify(d)).toThrow(/phones, desktop or both/);
  });
});

describe("LB-C2 rating chip + LB-A2/A5 on the storefront", () => {
  const product = (id: string, rating?: { average: number; count: number }) => ({ id, handle: `h-${id}`, title: `Piece ${id}`, price: 129_900, sizes: [{ label: "M", stock: 9 }], images: [{ alt: "", art: "tee", colour: "#000" }], rating }) as unknown as Product;
  it("rating only with enough reviews; crops, name and story reach the look", () => {
    expect(ratingChip({ average: 4.56, count: MIN_REVIEWS_FOR_CHIP })).toEqual({ text: "4.6 ★ (3)", label: "Rated 4.6 out of 5 from 3 reviews" });
    expect(ratingChip({ average: 5, count: MIN_REVIEWS_FOR_CHIP - 1 })).toBeNull();
    expect(ratingChip(undefined)).toBeNull();
    expect(ratingChip({ average: 9, count: 10 })?.text).toBe("5.0 ★ (10)");
    const block = { id: "lookbook", type: "runway_lookbook", ...base.lookbook, firstNumber: 21, looks: [look({ name: "Street Uniform", story: "Size up.", crops: { p1: { top: 0, bottom: 0.5, x: 0.5 } } }), look({ productIds: [] })] } as unknown as LookbookBlock;
    const [first, second] = resolveLookbook(block, new Map([["p1", product("p1", { average: 4.2, count: 12 })], ["p2", product("p2")]]));
    expect(first).toMatchObject({ number: 21, name: "Street Uniform", story: "Size up." });
    expect(first.pieces[0]).toMatchObject({ crop: { top: 0, bottom: 0.5, x: 0.5 }, rating: { text: "4.2 ★ (12)" } });
    expect(first.pieces[1]).toMatchObject({ crop: null, rating: null });
    expect(second).toMatchObject({ number: 22, name: null, story: null });
  });
});

describe("LB-D1 share links", () => {
  it("?look=N maps to a look on the page; anything else is ignored", () => {
    expect(lookIndexFromParam("21", 21, 6)).toBe(0);
    expect(lookIndexFromParam("26", 21, 6)).toBe(5);
    for (const bad of [null, "", "20", "27", "1e3", "-1", "21abc", "<script>", "99999"]) expect(lookIndexFromParam(bad, 21, 6), String(bad)).toBeNull();
  });
});

describe("LB-D4 look counts — consent only, no personal data, stable keys", () => {
  // In tests (no database) the route records into the in-memory development store.
  const store = resolveLookbookCounts()!;
  beforeEach(() => rateLimiter.reset());
  const ORIGIN = "http://localhost:3000";
  const KEY = "abc123def4";
  const consent = (analytics: boolean) => `ah_consent=${encodeURIComponent(`1.${NOTICES.cookies.version}.a${analytics ? 1 : 0}.d0.1765000000`)}`;
  const post = (body: unknown, cookie?: string, origin: string | null = ORIGIN, ip = "198.51.100.7") => {
    const h = new Headers({ "content-type": "application/json", "x-forwarded-for": ip });
    if (origin) h.set("origin", origin);
    if (cookie) h.set("cookie", cookie);
    return eventsPOST(new Request(`${ORIGIN}/api/lookbook/events`, { method: "POST", headers: h, body: JSON.stringify(body) }));
  };
  const place = async (p: string) => (await lookbookStats(store)).places[p] ?? [];

  it("counts only with analytics consent under the current Cookie Policy; always 204", async () => {
    const e = { layout: "store", look: KEY, kind: "view" };
    expect((await post(e)).status).toBe(204);
    expect((await post(e, consent(false))).status).toBe(204);
    expect((await post(e, `ah_consent=${encodeURIComponent("1.2000-01-01.a1.d0.1")}`)).status).toBe(204);
    expect(await place("store")).toEqual([]);
    expect((await post(e, consent(true))).status).toBe(204);
    expect((await post({ ...e, kind: "add" }, consent(true))).status).toBe(204);
    expect(await place("store")).toEqual([{ key: KEY, view: 1, piece: 0, add: 1, share: 0, save: 0, order: 0, addRate: 100 }]);
  });

  it("drops anything that isn't a known browser event — orders can't be faked from a browser", async () => {
    for (const bad of [
      { layout: "store", look: 3, kind: "view" },
      { layout: "store", look: "SHORT", kind: "view" },
      { layout: "store", look: "ABC123DEF4", kind: "view" },
      { layout: "x", look: KEY, kind: "view" },
      { layout: "lb-../x", look: KEY, kind: "view" },
      { layout: "store", look: KEY, kind: "order" },
      { layout: "store", look: KEY, kind: "purchase" },
      { layout: "store", look: KEY, kind: "view", email: "a@b.co" },
      [1],
      null,
    ]) {
      expect(parseLookbookEvent(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(parseLookbookEvent({ layout: "lb-aw26", look: KEY, kind: "share" })).toEqual({ layout: "lb-aw26", look: KEY, kind: "share" });
    expect([...LOOKBOOK_EVENT_KINDS]).toEqual(["view", "piece", "add", "share", "save", "order"]);
  });

  it("cross-origin → 403, oversize → 413, flood → 429", async () => {
    expect((await post({ layout: "store", look: KEY, kind: "view" }, consent(true), "https://evil.example")).status).toBe(403);
    expect((await post({ layout: "store", look: KEY, kind: "view", pad: "x".repeat(200) }, consent(true))).status).toBe(413);
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await post({ layout: "drop", look: KEY, kind: "view" }, consent(true), ORIGIN, "198.51.100.8")).status;
    expect(last).toBe(429);
  });

  it("every look gets a stable key on save; keys survive reordering; duplicates / bad keys refused", () => {
    const saved = parseLookbook(valid());
    const [k1, k2] = saved.looks.map((l) => l.key!);
    expect(k1).toMatch(/^[a-z0-9]{10}$/);
    expect(k2).not.toBe(k1);
    const moved = parseLookbook({ ...saved, looks: [saved.looks[1], saved.looks[0]] });
    expect(moved.looks.map((l) => l.key)).toEqual([k2, k1]);
    expect(() => parseLookbook({ ...saved, looks: [saved.looks[0], saved.looks[0]] })).toThrow(/look id/);
    expect(() => parseLookbook({ ...saved, looks: [{ ...saved.looks[0], key: "BAD" }, saved.looks[1]] })).toThrow(/look id/);
    // Older looks without a key get the same derived key every time.
    expect(lookKey({ image: LOOKBOOK_IMAGES[0] }, 0)).toBe(lookKey({ image: LOOKBOOK_IMAGES[0] }, 0));
    expect(lookKey({ image: LOOKBOOK_IMAGES[0] }, 0)).toMatch(/^[a-z0-9]{10}$/);
    expect(lookKey({ key: k1, image: "x" }, 5)).toBe(k1);
  });
});
