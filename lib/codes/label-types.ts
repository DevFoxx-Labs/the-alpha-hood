/**
 * CODE-30/31 label vocabulary. Pure — shared by the server (jobs) and the print page (client).
 *
 * Templates (black on white, square corners, Inter; no volt / red on labels):
 * - `bag-203` / `bag-300`: 50 × 25 mm thermal gap labels at 203 or 300 dpi (one label per page; any thermal printer
 *   through the OS driver: TSC / TVS / Zebra in label mode).
 * - `a4-65`: A4 sticker sheet, 65 up (38.1 × 21.2 mm, 5 × 13) for an office laser printer.
 * - `hang-300`: 50 × 75 mm retail hang tag (CODE-31): MRP incl. of all taxes, Legal Metrology declarations, QR to
 *   the product (`/q/<size SKU>`, CODE-60). Declarations need the CA / lawyer's confirmation.
 */
export const LABEL_TEMPLATES = ["bag-203", "bag-300", "a4-65", "hang-300"] as const;
export type LabelTemplate = (typeof LABEL_TEMPLATES)[number];
export const MAX_LABELS_PER_JOB = 500;
export const MAX_LABELS_PER_DAY = 2_000;

export interface TemplateSpec {
  label: string;
  widthMm: number;
  heightMm: number;
  /** Printer resolution: a barcode module is a whole number of printer dots (crisp bars). */
  dpi: number;
  /** Labels across × down on one sheet (thermal: 1 × 1 = one label per page). */
  across: number;
  down: number;
  /** A4 sheet margins (mm). */
  marginTopMm: number;
  marginLeftMm: number;
}

export const TEMPLATE_SPECS: Record<LabelTemplate, TemplateSpec> = {
  "bag-203": { label: "Thermal 50 × 25 mm (203 dpi)", widthMm: 50, heightMm: 25, dpi: 203, across: 1, down: 1, marginTopMm: 0, marginLeftMm: 0 },
  "bag-300": { label: "Thermal 50 × 25 mm (300 dpi)", widthMm: 50, heightMm: 25, dpi: 300, across: 1, down: 1, marginTopMm: 0, marginLeftMm: 0 },
  "a4-65": { label: "A4 sticker sheet · 65 up (38.1 × 21.2 mm)", widthMm: 38.1, heightMm: 21.2, dpi: 600, across: 5, down: 13, marginTopMm: 10.7, marginLeftMm: 4.65 },
  "hang-300": { label: "Hang tag 50 × 75 mm with MRP + QR (300 dpi)", widthMm: 50, heightMm: 75, dpi: 300, across: 1, down: 1, marginTopMm: 0, marginLeftMm: 0 },
};

export interface LabelLine {
  /** "rack" = a location label for a rack / bin (CODE-32): `sku` holds `MUM-01/R03`. Absent = a piece. */
  kind?: "piece" | "rack";
  productId: string;
  size: string;
  /** The size SKU = the Code 128 content. */
  sku: string;
  gtin: string | null;
  title: string;
  colour: string;
  /** MRP at print time (paise): printed on hang tags only ("MRP changed since print" later). */
  mrp: number;
  qty: number;
  /** Hang tag: the product's Legal Metrology declarations (from the catalogue). */
  legal?: { manufacturer: string; packer?: string; importer?: string; countryOfOrigin: string; netQuantity: string };
}

/** Hang tag extras for the whole job (server-built). */
export interface HangTagInfo {
  /** Month / year of manufacture or import, "MM/YYYY" (from the batch; typed per job). */
  mfd: string;
  /** Customer care contact from the store's legal settings. */
  care: string;
  /** Absolute base for the QR: `${qrBase}${size SKU}` (this site's /q/ link). */
  qrBase: string;
}

export interface LabelJob {
  id: string;
  createdAt: string;
  actor: string;
  source: { type: "product" | "transfer" | "scan" | "racks"; ref: string | null };
  template: LabelTemplate;
  lines: LabelLine[];
  total: number;
  hang?: HangTagInfo;
}

/** Quiet zone each side (modules) — Code 128 needs ≥ 10. */
export const QUIET_MODULES = 10;

/**
 * Module width (mm) for a barcode of `modules` (+ quiet zones) in `availableMm`, as a whole number of printer dots.
 * Returns null when even 1 dot is too wide (the SKU is too long for this label).
 */
export function moduleMm(modules: number, availableMm: number, dpi: number): number | null {
  const dot = 25.4 / dpi;
  const dots = Math.floor(availableMm / ((modules + 2 * QUIET_MODULES) * dot));
  return dots >= 1 ? dots * dot : null;
}

/** Narrowest bar most handheld scanners read reliably (≈ 6.7 mil). Thinner bars print, with a warning. */
export const MIN_RELIABLE_MODULE_MM = 0.165;
export const LABEL_PADDING_MM = (t: LabelTemplate) => (TEMPLATE_SPECS[t].widthMm < 45 ? 1.5 : 2);

/** How a Code 128 of `chars` characters fits a template: the bar width it gets, and whether scanners read it reliably. */
export function barcodeFit(chars: number, template: LabelTemplate): { moduleMm: number | null; reliable: boolean } {
  const t = TEMPLATE_SPECS[template];
  const m = moduleMm(11 * (chars + 3) + 2, t.widthMm - 2 * LABEL_PADDING_MM(template), t.dpi);
  return { moduleMm: m, reliable: m !== null && m >= MIN_RELIABLE_MODULE_MM };
}
