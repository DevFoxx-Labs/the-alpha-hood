import { inflateSync } from "node:zlib";
import { MediaError } from "./media";

/**
 * LB-A3: checks for a runway lookbook cut-out (upload kind "cutout"), on the server — the admin's browser can't be
 * trusted to have checked anything. A cut-out must be:
 * - a PNG with an alpha channel (RGBA or grey + alpha, 8-bit, not interlaced) — a JPEG or a flat PNG shows as a box;
 * - really cut out: its border is transparent and the figure fills a real part of it;
 * - tall (a head-to-toe figure) and sized for the stage: 1000–3000 px tall, at most 3000 px wide.
 *
 * The decode is bounded: dimensions are checked from the header first, and the inflate output is capped at exactly
 * the size those dimensions need (no decompression bombs).
 */
export const CUTOUT_MIN_HEIGHT = 1000;
export const CUTOUT_MAX_PX = 3000;
/** Height at least this many times the width (a standing figure). */
export const CUTOUT_MIN_RATIO = 1.2;
/** Share of the border pixels that must be (almost) fully transparent. */
const BORDER_CLEAR = 0.9;
/** Share of all pixels that must be (almost) opaque: there is a figure, not an empty canvas. */
const MIN_FIGURE = 0.04;

interface Header {
  width: number;
  height: number;
  bitDepth: number;
  colourType: number;
  interlace: number;
}

function chunks(png: Uint8Array): { header: Header; idat: Uint8Array } {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let header: Header | null = null;
  const parts: Uint8Array[] = [];
  let i = 8;
  while (i + 8 <= png.length) {
    const len = v.getUint32(i);
    const type = String.fromCharCode(png[i + 4], png[i + 5], png[i + 6], png[i + 7]);
    const start = i + 8;
    if (start + len > png.length) break;
    if (type === "IHDR" && len >= 13) {
      header = { width: v.getUint32(start), height: v.getUint32(start + 4), bitDepth: png[start + 8], colourType: png[start + 9], interlace: png[start + 12] };
    } else if (type === "IDAT") parts.push(png.subarray(start, start + len));
    else if (type === "IEND") break;
    i = start + len + 4; // data + CRC
  }
  if (!header) throw new MediaError("bad_type", "That file isn't a valid PNG.");
  const total = parts.reduce((n, p) => n + p.length, 0);
  const idat = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    idat.set(p, o);
    o += p.length;
  }
  return { header, idat };
}

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** The alpha value of every pixel (row-major), from an 8-bit RGBA or grey+alpha PNG. */
export function pngAlpha(png: Uint8Array): { width: number; height: number; alpha: Uint8Array } {
  const { header, idat } = chunks(png);
  const { width, height, bitDepth, colourType, interlace } = header;
  if (colourType !== 6 && colourType !== 4) throw new MediaError("bad_type", "The cut-out needs a transparent background: export it as a PNG with transparency (RGBA).");
  if (bitDepth !== 8) throw new MediaError("bad_type", "Export the cut-out as an 8-bit PNG (PNG-24 with transparency).");
  if (interlace !== 0) throw new MediaError("bad_type", "Export the cut-out as a non-interlaced PNG.");
  const bpp = colourType === 6 ? 4 : 2;
  const stride = width * bpp;
  let raw: Buffer;
  try {
    raw = inflateSync(idat, { maxOutputLength: (stride + 1) * height });
  } catch {
    throw new MediaError("bad_type", "That PNG couldn't be read.");
  }
  if (raw.length !== (stride + 1) * height) throw new MediaError("bad_type", "That PNG couldn't be read.");
  const alpha = new Uint8Array(width * height);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const r = line[x];
      cur[x] = f === 0 ? r : f === 1 ? r + a : f === 2 ? r + b : f === 3 ? r + ((a + b) >> 1) : f === 4 ? r + paeth(a, b, c) : -1;
      if (f > 4) throw new MediaError("bad_type", "That PNG couldn't be read.");
    }
    for (let x = 0; x < width; x++) alpha[y * width + x] = cur[x * bpp + bpp - 1];
    [prev, cur] = [cur, prev];
  }
  return { width, height, alpha };
}

/** Throws a MediaError with an admin-readable reason when the PNG isn't a usable cut-out. */
export function checkCutout(png: Uint8Array, size: { width: number; height: number }): void {
  const { width, height } = size;
  if (height < CUTOUT_MIN_HEIGHT || height > CUTOUT_MAX_PX || width > CUTOUT_MAX_PX || width < 100) {
    throw new MediaError("bad_dimensions", `Cut-outs must be ${CUTOUT_MIN_HEIGHT}–${CUTOUT_MAX_PX} px tall and at most ${CUTOUT_MAX_PX} px wide.`);
  }
  if (height < width * CUTOUT_MIN_RATIO) throw new MediaError("bad_dimensions", "Use a tall, head-to-toe cut-out cropped tight (taller than it is wide).");
  const { alpha } = pngAlpha(png);
  let border = 0, clear = 0, solid = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = alpha[y * width + x];
      if (a > 200) solid++;
      // Top and side edges only: a figure may stand on the bottom edge.
      if (y === 0 || x === 0 || x === width - 1) {
        border++;
        if (a < 16) clear++;
      }
    }
  }
  if (clear / border < BORDER_CLEAR) throw new MediaError("bad_type", "The background isn't transparent: remove it first, so only the figure is left.");
  if (solid / (width * height) < MIN_FIGURE) throw new MediaError("bad_type", "The cut-out looks empty: no figure found.");
}
