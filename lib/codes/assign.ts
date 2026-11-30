import type { CatalogStore, ProductRecord } from "@/lib/catalog/store";
import { buildColourSku, buildSizeSku, styleNumberOf } from "./format";

/**
 * CODE-02 / CODE-03: the one place that decides a product's SKUs before it is saved (create, edit, multi-colour style
 * editor, CSV import). Runs on the server; a client value is only ever a request.
 *
 * - **Generated when blank.** A new colour without a SKU gets `AH-{TYPE}-{STYLE}-{COLOUR}`; the style number is shared
 *   by every colour of the style (taken from a sibling's generated SKU, else the next number from the database
 *   counter). Each size without a SKU gets `{colour SKU}-{SIZE}`.
 * - **Locked once set.** A size SKU that is saved can't be changed or cleared (old tags, orders, stock and the feed
 *   point at it). A blank value on edit keeps the stored SKU. Removing a size retires its code (still resolves).
 * - A typed SKU is allowed only where none is stored yet (e.g. a supplier's code on a new colour).
 */
export class SkuLockedError extends Error {
  constructor(
    public readonly size: string,
    public readonly sku: string,
  ) {
    super(`Size ${size} already has SKU ${sku}. A size SKU can't be changed once it is saved — remove the size to retire it, or add a new size.`);
    this.name = "SkuLockedError";
  }
}

export interface AssignInput {
  record: ProductRecord;
  /** The stored record for an edit; null for a new colour. */
  previous: ProductRecord | null;
}

const MAX_ROUNDS = 3;

export async function assignCodes(store: Pick<CatalogStore, "findCode" | "nextStyleNumber">, items: AssignInput[], catalogue: ProductRecord[]): Promise<ProductRecord[]> {
  const ids = new Set(items.map((i) => i.record.id));
  const others = catalogue.filter((r) => !ids.has(r.id));
  /** Codes claimed by this batch so far (two new colours in one save must not get the same code). */
  const claimed = new Set<string>();
  const takenByOther = async (code: string, productId: string) => {
    if (claimed.has(code)) return true;
    const c = await store.findCode(code);
    return !!c && c.productId !== productId;
  };
  const styleNumbers = new Map<string, number>();
  const styleNumberFor = async (styleId: string): Promise<number> => {
    const hit = styleNumbers.get(styleId);
    if (hit) return hit;
    const sibling = [...others, ...items.map((i) => i.record)].filter((r) => r.styleId === styleId).map((r) => styleNumberOf(r.sku)).find((n): n is number => n !== null);
    const n = sibling ?? (await store.nextStyleNumber());
    styleNumbers.set(styleId, n);
    return n;
  };

  const out: ProductRecord[] = [];
  for (const { record, previous } of items) {
    const r = structuredClone(record);

    // Colour SKU: blank on edit keeps the stored one; blank on create is generated.
    if (!r.sku && previous) r.sku = previous.sku;
    if (!r.sku) {
      let made: string | null = null;
      let style = await styleNumberFor(r.styleId);
      for (let round = 0; round < MAX_ROUNDS && !made; round++) {
        // n-th colour code for this family within the style: BLK, BL2 … BL9.
        for (let n = 1; n <= 9 && !made; n++) {
          const cand = buildColourSku(r.category, style, r.colourFamily, n);
          if (!(await takenByOther(cand, r.id))) made = cand;
        }
        // Every shade taken (or the number was used by old data): a fresh style number for this colour.
        if (!made) style = await store.nextStyleNumber();
      }
      if (!made) throw new Error("Couldn't generate a free SKU — try again.");
      r.sku = made;
    }
    claimed.add(r.sku);

    // Size SKUs: locked once stored; blank keeps the stored one or is generated.
    const before = new Map((previous?.sizes ?? []).map((s) => [s.label, s.sku]));
    for (const s of r.sizes) {
      const stored = before.get(s.label);
      if (stored) {
        if (s.sku && s.sku !== stored) throw new SkuLockedError(s.label, stored);
        s.sku = stored;
      } else if (!s.sku) {
        s.sku = buildSizeSku(r.sku, s.label);
      }
      if (await takenByOther(s.sku, r.id)) throw new SkuTakenError(s.sku);
      claimed.add(s.sku);
    }
    out.push(r);
  }
  return out;
}

export class SkuTakenError extends Error {
  constructor(public readonly sku: string) {
    super(`SKU ${sku} is already used by another product (codes are never reused).`);
    this.name = "SkuTakenError";
  }
}
