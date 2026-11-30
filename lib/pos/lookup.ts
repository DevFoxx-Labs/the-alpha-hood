import { type CodeIndex, resolveCode } from "@/lib/codes/resolve";
import { DEFAULT_WAREHOUSE_CODE } from "@/lib/locations/types";
import { type StockDeps, stockMatrix } from "@/lib/stock/service";

/**
 * CODE-53 / POS-SALE-01: what the register shows for a scanned tag — the unit, its catalogue price (display only:
 * the bill is priced by `priceCart` on the server), and stock here / in other stores / online.
 * The service is ready; `GET /api/pos/lookup?code=` is added with the POS sign-in (POS-M1: device + PIN,
 * store-scoped), so a store can only look up from its own register.
 */
export type PosLookup =
  | { kind: "unit"; productId: string; size: string; title: string; colour: string; price: number; mrp: number; here: number; otherStores: { code: string; name: string; onHand: number }[]; online: number; sizes: { size: string; here: number }[] }
  | { kind: "colour"; productId: string; title: string; sizes: { size: string; here: number }[] }
  | { kind: "retired" | "unknown"; code: string | null };

export async function posLookup(deps: StockDeps & { index: CodeIndex }, storeCode: string, raw: unknown): Promise<PosLookup> {
  const r = await resolveCode(deps.index, raw);
  if (r.kind === "unknown" || r.kind === "retired") return { kind: r.kind, code: r.code };
  const product = await deps.commerce.getProductById(r.productId);
  if (!product) return { kind: "retired", code: r.code };
  const m = await stockMatrix(deps, { search: product.id });
  const row = m.rows.find((x) => x.productId === product.id);
  const here = (size: string) => row?.cells[storeCode]?.[size] ?? 0;
  const sizes = product.sizes.map((s) => ({ size: s.label, here: here(s.label) }));
  if (r.kind === "colour") return { kind: "colour", productId: product.id, title: product.title, sizes };
  return {
    kind: "unit",
    productId: product.id,
    size: r.size,
    title: product.title,
    colour: product.colour.name,
    price: product.price,
    mrp: product.mrp,
    here: here(r.size),
    otherStores: m.locations
      .filter((l) => l.code !== storeCode && l.code !== DEFAULT_WAREHOUSE_CODE && l.type !== "warehouse")
      .map((l) => ({ code: l.code, name: l.name, onHand: row?.cells[l.code]?.[r.size] ?? 0 }))
      .filter((x) => x.onHand > 0),
    online: row?.onlineAvailable[r.size] ?? 0,
    sizes,
  };
}
