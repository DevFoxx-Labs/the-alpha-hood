import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { checkCutout, pngAlpha } from "./cutout";
import { MediaError, parseMediaKind, prepareProductPhoto } from "./media";

/** A minimal PNG (CRCs zeroed — the intake doesn't check them). `px(x, y)` → [r, g, b, a]. */
function png(width: number, height: number, px: (x: number, y: number) => [number, number, number, number], opts: { colourType?: number; bitDepth?: number; interlace?: number; filter?: number } = {}) {
  const { colourType = 6, bitDepth = 8, interlace = 0, filter = 0 } = opts;
  const bpp = colourType === 6 ? 4 : colourType === 4 ? 2 : 3;
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(filter);
    let prev = new Array(bpp).fill(0);
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = px(x, y);
      const v = colourType === 6 ? [r, g, b, a] : colourType === 4 ? [r, a] : [r, g, b];
      // filter 1 (Sub): store the difference from the pixel on the left.
      rows.push(...(filter === 1 ? v.map((c, k) => (c - prev[k] + 256) & 255) : v));
      prev = v;
    }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    new DataView(out.buffer).setUint32(0, data.length);
    out.set([...type].map((c) => c.charCodeAt(0)), 4);
    out.set(data, 8);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([bitDepth, colourType, 0, 0, interlace], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Uint8Array.from(rows))), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const W = 400, H = 1200;
/** A standing figure: an opaque block in the middle, transparent around it, feet on the bottom edge. */
const figure = (x: number, y: number): [number, number, number, number] => (x > 120 && x < 280 && y > 100 ? [20, 20, 20, 255] : [255, 255, 255, 0]);

describe("LB-A3 cut-out checks (server side)", () => {
  it("accepts a tall RGBA PNG with a transparent background, any row filter", () => {
    expect(() => checkCutout(png(W, H, figure), { width: W, height: H })).not.toThrow();
    expect(() => checkCutout(png(W, H, figure, { filter: 1 }), { width: W, height: H })).not.toThrow();
    expect(() => checkCutout(png(W, H, figure, { colourType: 4 }), { width: W, height: H })).not.toThrow();
    expect(pngAlpha(png(W, H, figure)).alpha[0]).toBe(0);
  });

  it("refuses a solid background, an empty canvas, a flat PNG, 16-bit and interlaced PNGs", () => {
    expect(() => checkCutout(png(W, H, () => [255, 255, 255, 255]), { width: W, height: H })).toThrow(/isn't transparent/);
    expect(() => checkCutout(png(W, H, () => [0, 0, 0, 0]), { width: W, height: H })).toThrow(/empty/);
    expect(() => checkCutout(png(W, H, figure, { colourType: 2 }), { width: W, height: H })).toThrow(/transparent background/);
    expect(() => pngAlpha(png(4, 4, figure, { bitDepth: 16 }))).toThrow(/8-bit/);
    expect(() => pngAlpha(png(4, 4, figure, { interlace: 1 }))).toThrow(/non-interlaced/);
  });

  it("refuses wide, short or oversized cut-outs before decoding", () => {
    expect(() => checkCutout(png(1200, 1200, figure), { width: 1200, height: 1200 })).toThrow(/taller than it is wide/);
    expect(() => checkCutout(new Uint8Array(), { width: 400, height: 900 })).toThrow(/1000–3000 px tall/);
    expect(() => checkCutout(new Uint8Array(), { width: 400, height: 3001 })).toThrow(/1000–3000 px tall/);
  });

  it("refuses a PNG whose data is larger than its header says (no decompression bomb)", () => {
    const bomb = png(W, H, figure);
    // Same pixels, header claims a 1-px-shorter image: the inflate cap stops it.
    new DataView(bomb.buffer).setUint32(20, H - 1);
    expect(() => pngAlpha(bomb)).toThrow(MediaError);
  });

  it("the upload intake: kind 'cutout' is PNG only and runs the checks", () => {
    expect(parseMediaKind("cutout")).toBe("cutout");
    expect(parseMediaKind("svg")).toBeNull();
    const item = prepareProductPhoto(png(W, H, figure), "stf_test", new Date(), "cutout");
    expect(item).toMatchObject({ type: "image/png", width: W, height: H });
    expect(() => prepareProductPhoto(png(W, H, () => [255, 255, 255, 255]), "stf_test", new Date(), "cutout")).toThrow(/isn't transparent/);
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
    expect(() => prepareProductPhoto(jpeg, "stf_test", new Date(), "cutout")).toThrow(/PNG/);
  });
});
