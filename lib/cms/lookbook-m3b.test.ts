import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { cutoutPixels, cutoutSize } from "@/components/admin/upload-media";
import { FILM_IDS } from "@/lib/brand/films";
import { checkCutout } from "@/lib/catalog/cutout";
import { builtInContent, LOOKBOOK_IMAGES, parseLookbook } from "./homepage";
import { lookFilm, resolveLookbook, withUgc, type LookbookBlock } from "./lookbook";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "./mock-home";

/** LB-M3 batch 2: film per look (D6), customer photos per look (C4), plain-background removal (A4). */
const base = builtInContent(MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE);
const look = (over: Record<string, unknown> = {}) => ({ image: LOOKBOOK_IMAGES[0], alt: "A look", productIds: ["p1", "p2"], href: null, ...over });
const valid = (over: Record<string, unknown> = {}) => ({ ...base.lookbook, looks: [look(), look({ productIds: ["p3"] })], ...over });

describe("LB-D6 film per look", () => {
  it("only a built film id — never a URL, path or prototype key; optional", () => {
    const id = FILM_IDS[0];
    expect(parseLookbook(valid({ looks: [look({ film: id }), look()] })).looks[0].film).toBe(id);
    expect(parseLookbook(valid({ looks: [look({ film: "" }), look()] })).looks[0]).not.toHaveProperty("film");
    for (const bad of ["https://evil.example/x.mp4", "/brand/film/x.mp4", "__proto__", "constructor", 1]) {
      expect(() => parseLookbook(valid({ looks: [look({ film: bad }), look()] })), String(bad)).toThrow(/films/);
    }
  });

  it("resolves to the built files (portrait when there is one); none = no film", () => {
    const f = lookFilm(FILM_IDS[0]);
    expect(f?.mp4).toMatch(/^\/brand\/film\/.+\.mp4$/);
    expect(f?.webm).toMatch(/\.webm$/);
    expect(f?.poster).toMatch(/^\/brand\/film\//);
    expect(lookFilm(undefined)).toBeNull();
    expect(lookFilm("nope")).toBeNull();
  });
});

describe("LB-C4 customer photos per look", () => {
  it("an on/off switch; only literal true turns it on", () => {
    expect(parseLookbook(valid({ ugc: true })).ugc).toBe(true);
    expect(parseLookbook(valid({ ugc: "yes" }))).not.toHaveProperty("ugc");
    expect(parseLookbook(valid())).not.toHaveProperty("ugc");
  });

  it("each look gets the approved posts tagged with one of its pieces (at most 12)", () => {
    const block = { id: "lookbook", type: "runway_lookbook", ...base.lookbook, looks: [look(), look({ productIds: ["p3"] })] } as unknown as LookbookBlock;
    const product = (id: string) => ({ id, handle: id, title: id, price: 100, sizes: [{ label: "M", stock: 1 }], images: [], colours: [] }) as never;
    const looks = resolveLookbook(block, new Map(["p1", "p2", "p3"].map((id) => [id, product(id)])));
    expect(looks[0].ugc).toEqual([]);
    const posts = [
      { id: "u1", displayName: "Aman", caption: "Fits great", productIds: ["p2"], photo: "/api/ugc/u1/photo" },
      { id: "u2", displayName: "Riya", caption: "", productIds: ["p9"], photo: "/api/ugc/u2/photo" },
      ...Array.from({ length: 15 }, (_, i) => ({ id: `x${i}`, displayName: "X", caption: "", productIds: ["p3"], photo: `/api/ugc/x${i}/photo` })),
    ];
    const withPhotos = withUgc(looks, posts);
    expect(withPhotos[0].ugc).toEqual([{ id: "u1", name: "Aman", caption: "Fits great", photo: "/api/ugc/u1/photo" }]);
    expect(withPhotos[1].ugc).toHaveLength(12);
    expect(withUgc(looks, [])).toBe(looks);
  });
});

describe("LB-A4 remove a plain background", () => {
  /** A white studio photo with a dark standing figure (and a white shirt patch inside it). */
  function studio(w: number, h: number) {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const inFigure = x > w * 0.35 && x < w * 0.65 && y > h * 0.08;
        const shirt = inFigure && x > w * 0.45 && x < w * 0.55 && y > h * 0.3 && y < h * 0.45;
        const v = shirt ? 250 : inFigure ? 30 : 246 + ((x + y) % 5); // slight noise in the backdrop
        px.set([v, v, v, 255], i);
      }
    }
    return px;
  }

  it("removes the backdrop, keeps a white shirt inside the figure, and crops to the figure", () => {
    const w = 200, h = 400;
    const px = studio(w, h);
    const crop = cutoutPixels(px, w, h)!;
    expect(crop.removed).toBeGreaterThan(0.5);
    expect(px[3]).toBe(0); // corner → transparent
    const shirt = ((h * 0.38) | 0) * w + ((w * 0.5) | 0);
    expect(px[shirt * 4 + 3]).toBe(255); // enclosed white stays
    expect(crop.x).toBeGreaterThan(w * 0.3);
    expect(crop.x + crop.w).toBeLessThan(w * 0.7);
  });

  it("refuses a photo without a plain backdrop (nothing removed)", () => {
    const w = 50, h = 100;
    const px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) px.set([(i * 37) % 256, (i * 91) % 256, (i * 13) % 256, 255], i * 4);
    const crop = cutoutPixels(px, w, h);
    expect(crop === null || crop.removed < 0.15).toBe(true);
  });

  it("sizes for the server's limits: 1000–2400 px tall, never wider than 3000", () => {
    expect(cutoutSize(200, 400)).toEqual({ width: 500, height: 1000 });
    expect(cutoutSize(1500, 4000)).toEqual({ width: 900, height: 2400 });
    expect(cutoutSize(400, 1500)).toEqual({ width: 400, height: 1500 });
  });

  it("its output (encoded as RGBA PNG) passes the server's cut-out check", () => {
    const w = 500, h = 1200;
    const px = studio(w, h);
    const c = cutoutPixels(px, w, h)!;
    // Crop + transparent side margin, as fitCutout does (already ≥ 1000 px tall, so no scaling).
    const margin = Math.round(c.w * 0.04) + 2;
    const ow = c.w + margin * 2, oh = c.h;
    const rows = new Uint8Array(oh * (ow * 4 + 1));
    for (let y = 0; y < oh; y++) {
      for (let x = c.x; x < c.x + c.w; x++) {
        const from = ((y + c.y) * w + x) * 4;
        rows.set(px.subarray(from, from + 4), y * (ow * 4 + 1) + 1 + (x - c.x + margin) * 4);
      }
    }
    expect(oh).toBeGreaterThanOrEqual(1000);
    expect(() => checkCutout(encode(ow, oh, rows), { width: ow, height: oh })).not.toThrow();
  });
});

function encode(w: number, h: number, rows: Uint8Array): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    new DataView(out.buffer).setUint32(0, data.length);
    out.set([...type].map((c) => c.charCodeAt(0)), 4);
    out.set(data, 8);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
