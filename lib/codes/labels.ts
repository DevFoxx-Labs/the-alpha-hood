import { randomBytes } from "node:crypto";
import type { CatalogStore } from "@/lib/catalog/store";
import type { CommerceAdapter } from "@/lib/commerce/types";
import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import type { TransferStore } from "@/lib/stock/transfers";
import type { LocationStore } from "@/lib/locations/store";
import { normaliseSize } from "./format";
import { PLACEHOLDER_PREFIX, readLegalConfig } from "@/lib/legal/config";
import { siteUrl } from "@/lib/seo/site";
import { type CodeIndex, resolveCode } from "./resolve";
import { LABEL_TEMPLATES, type LabelJob, type LabelLine, type LabelTemplate, MAX_LABELS_PER_DAY, MAX_LABELS_PER_JOB } from "./label-types";

/**
 * CODE-30: barcode label jobs. A job is the exact list of labels to print (product, size, size SKU, qty), built on
 * the server from a source — a product (sizes × quantities), a dispatched transfer, or a list of scanned codes.
 * The client never sends a SKU or a title to print; it sends ids / codes / quantities only.
 * - Caps: ≤ 500 labels a job, ≤ 2,000 a day per staff member (counted in the database).
 * - Every job is stored (who, when, source, lines, template) and audited; creating it locks the SKUs it prints
 *   (CODE-03: tags exist now).
 */
export interface LabelJobStore {
  create(job: LabelJob): Promise<LabelJob>;
  get(id: string): Promise<LabelJob | null>;
  /** Newest first. */
  list(limit?: number): Promise<LabelJob[]>;
  /** Labels this staff member put in jobs since `since`. */
  labelsSince(actor: string, since: Date): Promise<number>;
}

export const LABEL_JOB_ID_RE = /^lbl_[a-f0-9]{20}$/;
export const newLabelJobId = () => `lbl_${randomBytes(10).toString("hex")}`;

export function createMemoryLabelJobStore(): LabelJobStore {
  const rows = new Map<string, LabelJob>();
  return {
    async create(job) {
      rows.set(job.id, structuredClone(job));
      return structuredClone(job);
    },
    async get(id) {
      const j = rows.get(id);
      return j ? structuredClone(j) : null;
    },
    async list(limit = 50) {
      return [...rows.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map((j) => structuredClone(j));
    },
    async labelsSince(actor, since) {
      return [...rows.values()].filter((j) => j.actor === actor && j.createdAt >= since.toISOString()).reduce((n, j) => n + j.total, 0);
    },
  };
}

export function resolveLabelJobs(env: Env = process.env): LabelJobStore {
  const db = dbStores(env);
  if (db) return db.labelJobs;
  if (mockDataAllowed(env)) return devSingleton("label-jobs", createMemoryLabelJobStore);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("Label printing");
  };
  return { create: fail, get: fail, list: fail, labelsSince: fail };
}

export class LabelError extends Error {
  constructor(
    message: string,
    public readonly status = 422,
  ) {
    super(message);
    this.name = "LabelError";
  }
}

export interface LabelDeps {
  commerce: CommerceAdapter;
  /** Own backend: the catalogue store (stored size SKUs + the code index + locks); null on a mock / platform catalogue. */
  catalog: Pick<CatalogStore, "getRecord" | "lockCodes"> | null;
  index: CodeIndex;
  transfers: TransferStore;
  jobs: LabelJobStore;
  /** For rack labels (CODE-32). */
  locations?: Pick<LocationStore, "get">;
}

type Want = { productId: string; size: string; qty: number };

/** The printable line for one product size: title, colour, size SKU from the catalogue — never from the client. */
async function lineFor(deps: LabelDeps, w: Want): Promise<LabelLine> {
  const p = await deps.commerce.getProductById(w.productId);
  if (!p || !p.sizes.some((s) => s.label === w.size)) throw new LabelError("A product or size wasn't found — reload and try again.");
  const rec = deps.catalog ? await deps.catalog.getRecord(w.productId) : null;
  const sku = rec?.sizes.find((s) => s.label === w.size)?.sku ?? `${p.sku}-${normaliseSize(w.size)}`;
  const gtin = rec?.sizes.find((s) => s.label === w.size)?.barcode ?? null;
  return { productId: p.id, size: w.size, sku, gtin, title: p.title.split(" — ")[0], colour: p.colour.name, mrp: p.mrp, qty: w.qty, legal: p.legal };
}

const qtyOf = (v: unknown, what: string) => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > MAX_LABELS_PER_JOB) throw new LabelError(`${what}: a whole number from 0 to ${MAX_LABELS_PER_JOB}.`);
  return v;
};

export async function createLabelJob(deps: LabelDeps, input: Record<string, unknown>, actor: string, now = new Date()): Promise<LabelJob> {
  const template = typeof input.template === "string" && (LABEL_TEMPLATES as readonly string[]).includes(input.template) ? (input.template as LabelTemplate) : null;
  if (!template) throw new LabelError("Choose a label template.");
  const src = input.source && typeof input.source === "object" ? (input.source as Record<string, unknown>) : {};
  let wants: Want[] = [];
  let source: LabelJob["source"];

  if (src.type === "product") {
    if (typeof src.productId !== "string" || src.productId.length > 64) throw new LabelError("Choose a product.");
    const q = src.quantities && typeof src.quantities === "object" && !Array.isArray(src.quantities) ? (src.quantities as Record<string, unknown>) : {};
    wants = Object.entries(q).map(([size, v]) => ({ productId: src.productId as string, size: size.slice(0, 16), qty: qtyOf(v, `Size ${size.slice(0, 16)}`) }));
    source = { type: "product", ref: src.productId };
  } else if (src.type === "transfer") {
    const t = typeof src.transferId === "string" && /^trf_[a-f0-9]{20}$/.test(src.transferId) ? await deps.transfers.get(src.transferId) : null;
    if (!t) throw new LabelError("Transfer not found.");
    if (t.status !== "dispatched" && t.status !== "received") throw new LabelError("Print labels for a transfer once it is dispatched.");
    wants = t.lines.map((l) => ({ productId: l.productId, size: l.size, qty: t.status === "received" ? (l.received ?? l.qty) : l.qty }));
    source = { type: "transfer", ref: t.number };
  } else if (src.type === "racks") {
    // CODE-32 rack / bin labels for stock counts: `MUM-01/R03`. Location from the store list, never from text.
    const loc = typeof src.locationId === "string" && /^loc_[a-f0-9]{20}$/.test(src.locationId) && deps.locations ? await deps.locations.get(src.locationId) : null;
    if (!loc) throw new LabelError("Choose a location.");
    const racks = Array.isArray(src.racks) ? [...new Set(src.racks.map((r) => (typeof r === "string" ? r.trim().toUpperCase() : "")))] : [];
    if (racks.length === 0 || racks.length > 200 || racks.some((r) => !/^[A-Z0-9-]{1,10}$/.test(r))) throw new LabelError("Rack names: 1–10 letters, digits or dashes (e.g. R03, B2-TOP); up to 200.");
    const rackLines: LabelLine[] = racks.map((r) => ({ kind: "rack", productId: "", size: r, sku: `${loc.code}/${r}`, gtin: null, title: loc.name, colour: `Rack ${r}`, mrp: 0, qty: 1 }));
    const job: LabelJob = { id: newLabelJobId(), createdAt: now.toISOString(), actor, source: { type: "racks", ref: loc.code }, template, lines: rackLines, total: rackLines.length };
    const today = await deps.jobs.labelsSince(actor, new Date(now.getTime() - 86_400_000));
    if (today + job.total > MAX_LABELS_PER_DAY) throw new LabelError(`Daily limit: ${MAX_LABELS_PER_DAY} labels per person.`, 429);
    if (template === "hang-300") throw new LabelError("Rack labels use a bag-tag template.");
    return deps.jobs.create(job);
  } else if (src.type === "scan") {
    if (!Array.isArray(src.codes) || src.codes.length === 0 || src.codes.length > MAX_LABELS_PER_JOB) throw new LabelError(`Scan 1–${MAX_LABELS_PER_JOB} codes.`);
    const merged = new Map<string, Want>();
    for (const raw of src.codes) {
      const r = await resolveCode(deps.index, raw);
      if (r.kind !== "unit") throw new LabelError(r.kind === "colour" ? `${r.code} is a colour code — scan a size label or choose the product.` : `Unknown or retired code${r.code ? ` ${r.code}` : ""}.`);
      const k = `${r.productId}::${r.size}`;
      merged.set(k, { productId: r.productId, size: r.size, qty: (merged.get(k)?.qty ?? 0) + 1 });
    }
    wants = [...merged.values()];
    source = { type: "scan", ref: null };
  } else {
    throw new LabelError("Choose what to print labels for.");
  }

  wants = wants.filter((w) => w.qty > 0);
  if (wants.length === 0) throw new LabelError("Enter how many labels to print.");
  const total = wants.reduce((n, w) => n + w.qty, 0);
  if (total > MAX_LABELS_PER_JOB) throw new LabelError(`Up to ${MAX_LABELS_PER_JOB} labels per print job.`);
  const today = await deps.jobs.labelsSince(actor, new Date(now.getTime() - 86_400_000));
  if (today + total > MAX_LABELS_PER_DAY) throw new LabelError(`Daily limit: ${MAX_LABELS_PER_DAY} labels per person (${Math.max(0, MAX_LABELS_PER_DAY - today)} left today).`, 429);

  const lines: LabelLine[] = [];
  for (const w of wants) lines.push(await lineFor(deps, w));

  // Hang tags carry legal declarations: never print a placeholder or a missing value on a permanent tag.
  let hang: LabelJob["hang"];
  if (template === "hang-300") {
    const mfd = typeof input.mfd === "string" ? input.mfd.trim() : "";
    const m = /^(0[1-9]|1[0-2])\/(20\d{2})$/.exec(mfd);
    if (!m || Number(m[2]) * 12 + Number(m[1]) > now.getUTCFullYear() * 12 + now.getUTCMonth() + 1) throw new LabelError("Month and year of manufacture / import as MM/YYYY (not in the future).");
    const legal = readLegalConfig();
    const care = [legal.supportPhone, legal.supportEmail].filter((v) => v && !v.startsWith(PLACEHOLDER_PREFIX)).join(" · ");
    if (!care) throw new LabelError("Add the customer-care phone or email in Admin → Settings → Legal before printing hang tags.");
    for (const l of lines) {
      const g = l.legal;
      if (!g || [g.manufacturer, g.countryOfOrigin, g.netQuantity].some((v) => !v || v.startsWith(PLACEHOLDER_PREFIX) || v.trim().length < 2)) {
        throw new LabelError(`${l.title}: fill in the manufacturer, country of origin and net quantity before printing hang tags.`);
      }
    }
    hang = { mfd, care: care.slice(0, 120), qrBase: siteUrl("/q/") };
  } else {
    for (const l of lines) delete l.legal; // bag tags don't need them
  }
  const job: LabelJob = { id: newLabelJobId(), createdAt: now.toISOString(), actor, source, template, lines, total, ...(hang ? { hang } : {}) };
  const saved = await deps.jobs.create(job);
  // CODE-03: tags now exist for these SKUs.
  if (deps.catalog) await deps.catalog.lockCodes(lines.map((l) => l.sku), now);
  return saved;
}
