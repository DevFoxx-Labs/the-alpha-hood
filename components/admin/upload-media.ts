/**
 * Admin uploads to our own media store (POST /api/admin/media), with real progress, plus the signature "auto-fit".
 * One helper for every admin upload screen (homepage, product photos, categories).
 *
 * - `uploadMedia` uses XMLHttpRequest because `fetch` can't report upload progress. `onProgress` gets 0–100 while the
 *   bytes go up. After 100 the server still checks and stores the file, and the caller shows "Processing…".
 * - `fitSignature` runs in the admin's browser (canvas, no extra package). It turns white or light paper
 *   transparent, trims the empty edges, scales the signature to fit the space it's shown in, and returns a PNG.
 *   The server still checks every upload itself (type sniffing, size limits). This step only prepares the file.
 */

export type UploadKind = "photo" | "signature" | "cutout";
export interface Uploaded {
  id: string;
  url: string;
  width: number;
  height: number;
}

export function uploadMedia(file: Blob, { kind = "photo", onProgress }: { kind?: UploadKind; onProgress?: (pct: number) => void } = {}): Promise<Uploaded> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", kind === "photo" ? "/api/admin/media" : `/api/admin/media?kind=${kind}`);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.responseType = "json";
    xhr.timeout = 120_000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onload = () => {
      const data = xhr.response as (Partial<Uploaded> & { error?: { message?: string } }) | null;
      if (xhr.status >= 200 && xhr.status < 300 && data?.id && data.url) resolve(data as Uploaded);
      else reject(new Error(data?.error?.message ?? `Upload failed (${xhr.status || "network"}).`));
    };
    xhr.onerror = () => reject(new Error("Upload failed: check your connection and try again."));
    xhr.ontimeout = () => reject(new Error("Upload timed out. Try a smaller file."));
    xhr.send(file);
  });
}

/** Where the signature is shown: up to 220 × 56 CSS px. The fitted file is ~4× that, so it stays sharp on 3× screens. */
export const SIGNATURE_BOX = { width: 960, height: 240 } as const;

/**
 * The pixel work of the auto-fit, on raw RGBA (no DOM, so it can be tested):
 * 1. paper → transparent: alpha follows how dark a pixel is (white 0, ink full), and the existing alpha is kept;
 * 2. bounding box of the ink (alpha > 24), plus a small margin.
 * Returns the cleaned pixels (same buffer) and the crop rectangle, or null if there's no ink at all.
 */
export function cleanSignaturePixels(px: Uint8ClampedArray, width: number, height: number): { x: number; y: number; w: number; h: number } | null {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      // ≥ 225 is paper (0), ≤ 120 is solid ink (255), smooth in between (keeps anti-aliased edges).
      const ink = lum >= 225 ? 0 : lum <= 120 ? 255 : Math.round(((225 - lum) / 105) * 255);
      const a = Math.min(px[i + 3], ink);
      px[i + 3] = a;
      if (a > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.03) + 2;
  const x = Math.max(0, minX - pad), y = Math.max(0, minY - pad);
  return { x, y, w: Math.min(width, maxX + pad + 1) - x, h: Math.min(height, maxY + pad + 1) - y };
}

/** Output size: fit inside SIGNATURE_BOX (never upscale), at least 16 px per side (the server's minimum). */
export function fitSize(w: number, h: number, box: { width: number; height: number } = SIGNATURE_BOX): { width: number; height: number } {
  const k = Math.min(1, box.width / w, box.height / h);
  return { width: Math.max(16, Math.round(w * k)), height: Math.max(16, Math.round(h * k)) };
}

/** Work on at most this many pixels per side, so a huge phone photo of a signature doesn't freeze the tab. */
const WORK_MAX = 2400;

export async function fitSignature(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That file couldn't be read as an image.");
  });
  const k = Math.min(1, WORK_MAX / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * k)), h = Math.max(1, Math.round(bitmap.height * k));
  const work = document.createElement("canvas");
  work.width = w;
  work.height = h;
  const ctx = work.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This browser can't prepare the image. Choose “Use as uploaded”.");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const data = ctx.getImageData(0, 0, w, h);
  const crop = cleanSignaturePixels(data.data, w, h);
  if (!crop) throw new Error("No signature found in that image: it looks blank.");
  ctx.putImageData(data, 0, 0);
  const size = fitSize(crop.w, crop.h);
  const out = document.createElement("canvas");
  out.width = size.width;
  out.height = size.height;
  const octx = out.getContext("2d");
  if (!octx) throw new Error("This browser can't prepare the image. Choose “Use as uploaded”.");
  octx.imageSmoothingQuality = "high";
  octx.drawImage(work, crop.x, crop.y, crop.w, crop.h, 0, 0, size.width, size.height);
  return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't prepare the image."))), "image/png"));
}

// ── LB-A4: plain-background removal for lookbook cut-outs ─────────────────────────────────────────────────────────

/** Cut-out size the server accepts (lib/catalog/cutout.ts): 1000–3000 px tall, ≤ 3000 px wide, taller than wide. */
export const CUTOUT_TARGET = { minHeight: 1000, maxHeight: 2400, maxWidth: 3000 } as const;

/**
 * The pixel work of "Remove plain background", on raw RGBA (no DOM, so it can be tested). For studio photos on a
 * plain, even backdrop — not a full AI matting:
 * 1. the backdrop colour = the median of the border pixels;
 * 2. flood-fill from every border pixel through pixels close to that colour (so a white shirt inside the figure is
 *    kept — it isn't connected to the border through backdrop-coloured pixels) → transparent;
 * 3. a soft edge: pixels next to the removed area that are only a little different get partial transparency;
 * 4. the bounding box of what's left (alpha > 24), with a margin on the top and sides (the feet may touch the bottom).
 * Returns the crop, or null when nothing (or everything) was removed — then the photo isn't on a plain backdrop.
 */
export function cutoutPixels(px: Uint8ClampedArray, width: number, height: number, tolerance = 34): { x: number; y: number; w: number; h: number; removed: number } | null {
  const n = width * height;
  const border: number[] = [];
  for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) border.push(y * width, y * width + width - 1);
  const median = (k: number) => {
    const v = border.map((i) => px[i * 4 + k]).sort((a, b) => a - b);
    return v[v.length >> 1];
  };
  const bg = [median(0), median(1), median(2)];
  const dist = (i: number) => Math.hypot(px[i * 4] - bg[0], px[i * 4 + 1] - bg[1], px[i * 4 + 2] - bg[2]);
  const removed = new Uint8Array(n);
  const stack: number[] = [];
  for (const i of border) {
    if (!removed[i] && dist(i) <= tolerance) {
      removed[i] = 1;
      stack.push(i);
    }
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % width, y = (i / width) | 0;
    const next = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1];
    for (const j of next) {
      if (j >= 0 && !removed[j] && dist(j) <= tolerance) {
        removed[j] = 1;
        stack.push(j);
      }
    }
  }
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (removed[i]) {
      px[i * 4 + 3] = 0;
      count++;
      continue;
    }
    // Soft edge: a kept pixel touching the backdrop that is still close to its colour fades out a little.
    const x = i % width, y = (i / width) | 0;
    const touches = (x > 0 && removed[i - 1]) || (x < width - 1 && removed[i + 1]) || (y > 0 && removed[i - width]) || (y < height - 1 && removed[i + width]);
    if (touches) {
      const d = dist(i);
      if (d < tolerance * 1.8) px[i * 4 + 3] = Math.min(px[i * 4 + 3], Math.round(255 * ((d - tolerance) / (tolerance * 0.8))));
    }
  }
  if (count === 0 || count === n) return null;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (px[(y * width + x) * 4 + 3] > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const pad = Math.round((maxY - minY) * 0.02) + 2;
  const x = Math.max(0, minX - pad), y = Math.max(0, minY - pad);
  return { x, y, w: Math.min(width, maxX + pad + 1) - x, h: Math.min(height, maxY + 1) - y, removed: count / n };
}

/** Output size for a cut-out: tall enough for the server (≥ 1000 px), not more than needed (≤ 2400), never too wide. */
export function cutoutSize(w: number, h: number): { width: number; height: number } {
  let k = h < CUTOUT_TARGET.minHeight ? CUTOUT_TARGET.minHeight / h : Math.min(1, CUTOUT_TARGET.maxHeight / h);
  if (w * k > CUTOUT_TARGET.maxWidth) k = CUTOUT_TARGET.maxWidth / w;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/**
 * "Remove plain background" in the admin's browser (canvas, no extra package, nothing sent anywhere else): the photo
 * comes back as a transparent PNG, trimmed and sized for the stage. A transparent side margin is added so the server's
 * cut-out check (transparent edges) passes. The server still checks the result itself.
 */
export async function fitCutout(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That file couldn't be read as an image.");
  });
  const k = Math.min(1, WORK_MAX / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * k)), h = Math.max(1, Math.round(bitmap.height * k));
  const work = document.createElement("canvas");
  work.width = w;
  work.height = h;
  const ctx = work.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This browser can't prepare the image. Upload a transparent PNG instead.");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const data = ctx.getImageData(0, 0, w, h);
  const crop = cutoutPixels(data.data, w, h);
  if (!crop || crop.removed < 0.15) throw new Error("No plain background found. Use a photo on a plain, even backdrop, or upload a transparent PNG.");
  ctx.putImageData(data, 0, 0);
  // Side margin of 4 % each side, so the figure never touches the left/right edges.
  const margin = Math.round(crop.w * 0.04) + 2;
  const size = cutoutSize(crop.w + margin * 2, crop.h);
  if (size.height < size.width * 1.2) throw new Error("The figure is wider than it is tall. Use a head-to-toe photo.");
  const out = document.createElement("canvas");
  out.width = size.width;
  out.height = size.height;
  const octx = out.getContext("2d");
  if (!octx) throw new Error("This browser can't prepare the image. Upload a transparent PNG instead.");
  octx.imageSmoothingQuality = "high";
  const scale = size.height / crop.h;
  octx.drawImage(work, crop.x, crop.y, crop.w, crop.h, Math.round(margin * scale), 0, Math.round(crop.w * scale), size.height);
  return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't prepare the image."))), "image/png"));
}

/**
 * LB-A3 helper: a ready cut-out PNG as the server reads it — 8-bit RGBA, not interlaced. A 16-bit or interlaced
 * export (common from Photoshop / phone editors) is redrawn on a canvas, which keeps the transparency and writes an
 * 8-bit, non-interlaced PNG. Files that are already fine are sent as they are. The server still checks everything.
 */
export async function normaliseCutoutPng(file: Blob): Promise<Blob> {
  const head = new Uint8Array(await file.slice(0, 33).arrayBuffer());
  const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  if (!isPng) return file;
  const bitDepth = head[24], colourType = head[25], interlace = head[28];
  const fine = bitDepth === 8 && (colourType === 6 || colourType === 4) && interlace === 0;
  if (fine) return file;
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That PNG couldn't be read.");
  });
  const c = document.createElement("canvas");
  c.width = bitmap.width;
  c.height = bitmap.height;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser can't prepare the image. Export the PNG as 8-bit (PNG-24 with transparency).");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't prepare the image."))), "image/png"));
}
