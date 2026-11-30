/**
 * Product codes (BARCODES.md CODE-01/02/04). Pure — safe for client components and migrations.
 *
 *   Colour SKU  AH-{TYPE}-{STYLE}-{COLOUR}        AH-HD-0042-BLK
 *   Size SKU    {colour SKU}-{SIZE}                AH-HD-0042-BLK-M   ← the sellable unit (barcode, stock, POS)
 *
 * - TYPE from the product's top-level category, COLOUR from its colour family (lists below; first draft — owner to
 *   approve, BARCODES.md §12 Q2). Codes can be added, never renamed or reused.
 * - STYLE: 4 digits from the database counter `code:style` (never reused; gaps are fine).
 * - Existing SKUs are kept as they are (§12 Q3, recommended); only missing size SKUs are filled as
 *   `{colour SKU}-{SIZE}` — so a size SKU is always derivable from the colour SKU unless an admin set it.
 */
export const BRAND_PREFIX = "AH";
export const SKU_RE = /^[A-Z0-9][A-Z0-9-]{2,39}$/;
export const SKU_MAX = 40;

/** Top-level category handle → 2-letter product type. Unknown categories use "GN" (general). */
export const PRODUCT_TYPE_CODES: Record<string, string> = {
  shirts: "SH",
  "t-shirts": "TS",
  jeans: "JN",
  trousers: "TR",
  jackets: "JK",
  "cargo-pants": "CG",
  joggers: "JG",
  hoodies: "HD",
  sweaters: "SW",
  "co-ords": "CO",
  shorts: "SR",
  sneakers: "SN",
  sunglasses: "SG",
  accessories: "AC",
};
export const FALLBACK_TYPE_CODE = "GN";

/** Colour family → 3-letter colour code. A second shade of one family in the same style gets a numbered code (BL2…). */
export const COLOUR_CODES: Record<string, string> = {
  black: "BLK",
  white: "WHT",
  grey: "GRY",
  navy: "NVY",
  blue: "BLU",
  green: "GRN",
  olive: "OLV",
  beige: "BEG",
  brown: "BRN",
  maroon: "MRN",
  cream: "CRM",
  multi: "MLT",
};
export const FALLBACK_COLOUR_CODE = "CLR";

/** Size label → code part: "M" → "M", "UK 9" → "UK9", "One size" → "FS", "32" → "32". */
export function normaliseSize(label: string): string {
  const t = label.trim().toUpperCase();
  if (t === "ONE SIZE" || t === "FREE SIZE" || t === "FS") return "FS";
  const s = t.replace(/[^A-Z0-9]/g, "");
  if (!s) throw new Error(`Size label has no code characters: ${label}`);
  return s.slice(0, 6);
}

export const typeCode = (category: string) => PRODUCT_TYPE_CODES[category] ?? FALLBACK_TYPE_CODE;

/** n-th colour code for a family inside one style: BLK, then BL2, BL3… (always 3 characters). */
export function colourCode(family: string, n = 1): string {
  const base = COLOUR_CODES[family] ?? FALLBACK_COLOUR_CODE;
  return n <= 1 ? base : `${base.slice(0, 2)}${Math.min(n, 9)}`;
}

export const styleCode = (n: number) => {
  if (!Number.isSafeInteger(n) || n < 1 || n > 9_999) throw new Error(`Style number out of range: ${n}`);
  return String(n).padStart(4, "0");
};

export function buildColourSku(category: string, styleNumber: number, family: string, n = 1): string {
  return `${BRAND_PREFIX}-${typeCode(category)}-${styleCode(styleNumber)}-${colourCode(family, n)}`;
}

export function buildSizeSku(colourSku: string, sizeLabel: string): string {
  const sku = `${colourSku}-${normaliseSize(sizeLabel)}`;
  if (sku.length > SKU_MAX || !SKU_RE.test(sku)) throw new Error(`Size SKU too long or invalid: ${sku}`);
  return sku;
}

/** The style number inside a generated colour SKU (AH-HD-0042-BLK → 42), or null for SKUs in another format. */
export function styleNumberOf(colourSku: string): number | null {
  const m = /^AH-[A-Z]{2}-(\d{4})-[A-Z0-9]{3}$/.exec(colourSku);
  return m ? Number(m[1]) : null;
}

// ── The code index (CODE-11) ──────────────────────────────────────────────────────────────────────

export type CodeKind = "colour_sku" | "size_sku" | "gtin";
export type CodeStatus = "active" | "retired";

export interface ProductCode {
  code: string;
  kind: CodeKind;
  productId: string;
  /** null for a colour SKU. */
  size: string | null;
  status: CodeStatus;
  /** CODE-03: when a printed tag first carried this code (null = never printed). */
  lockedAt?: string | null;
}

/** Every code a stored product claims (colour SKU, each size SKU, each GTIN). Upper-case, de-duplicated. */
export function recordCodes(r: { id: string; sku: string; sizes: { label: string; sku?: string; barcode?: string }[] }): Omit<ProductCode, "status">[] {
  const out = new Map<string, Omit<ProductCode, "status">>();
  const add = (code: string | undefined, kind: CodeKind, size: string | null) => {
    const c = code?.trim().toUpperCase();
    if (c && !out.has(c)) out.set(c, { code: c, kind, productId: r.id, size });
  };
  add(r.sku, "colour_sku", null);
  for (const s of r.sizes) {
    add(s.sku, "size_sku", s.label);
    add(s.barcode, "gtin", s.label);
  }
  return [...out.values()];
}

/**
 * How a product's code rows change on save. `existing` = rows the index holds for this product; `taken` = rows for
 * the wanted codes that belong to OTHER products (any status — codes are never reused). Pure: every store applies it
 * inside its own transaction.
 */
export function planCodeSync(wanted: Omit<ProductCode, "status">[], existing: ProductCode[], taken: ProductCode[]) {
  if (taken.length) return { conflict: taken[0].code, insert: [], update: [], retire: [] };
  const mine = new Map(existing.map((c) => [c.code, c]));
  const want = new Set(wanted.map((w) => w.code));
  const insert = wanted.filter((w) => !mine.has(w.code)).map((w) => ({ ...w, status: "active" as const }));
  const update = wanted
    .filter((w) => mine.has(w.code))
    .filter((w) => {
      const c = mine.get(w.code)!;
      return c.status !== "active" || c.kind !== w.kind || c.size !== w.size;
    })
    .map((w) => ({ ...w, status: "active" as const }));
  const retire = existing.filter((c) => !want.has(c.code) && c.status === "active").map((c) => c.code);
  return { conflict: null as string | null, insert, update, retire };
}
