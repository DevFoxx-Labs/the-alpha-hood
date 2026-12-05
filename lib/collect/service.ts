import type { Address } from "@/lib/checkout/address";
import type { LocationStore } from "@/lib/locations/store";
import { DEFAULT_WAREHOUSE_CODE, type Location } from "@/lib/locations/types";
import type { Env } from "@/lib/mock-guard";
import type { StockLedger } from "@/lib/stock/ledger";

/**
 * POS-SALE-10 click & collect (M7c) — the rules shared by checkout and the store counter.
 *
 * - Switch: `CLICK_COLLECT_ENABLED` (Admin → Settings; fail closed — on only when exactly "true").
 * - A pickup store: active (not closed), a store (not a warehouse), "Click & collect" ticked in Stores & locations,
 *   not the online warehouse.
 * - Offered only when every item is on that store's shelf now (stock ledger, minus the store's safety stock).
 * - Prepaid only (no cash on delivery); no shipping fee; ready orders not collected within
 *   `CLICK_COLLECT_PICKUP_DAYS` (default 7) are cancelled and refunded.
 */
export const clickCollectEnabled = (env: Env = process.env) => env.CLICK_COLLECT_ENABLED === "true";

export function pickupDays(env: Env = process.env): number {
  const n = Number(env.CLICK_COLLECT_PICKUP_DAYS);
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : 7;
}

export const STORE_CODE_RE = /^[A-Z]{2,4}-\d{2}$/;

export function isPickupStore(l: Location | null | undefined): l is Location {
  return !!l && l.code !== DEFAULT_WAREHOUSE_CODE && l.type !== "warehouse" && l.status !== "closed" && l.capabilities.clickAndCollect;
}

export interface PickupStore {
  code: string;
  name: string;
  city: string;
  address: string;
  /** Every item of the bag is on this store's shelf now. */
  available: boolean;
}

type Need = { productId: string; size: string; quantity: number };

/** Stores the customer can pick from, with "all items here?" for the current bag. */
export async function pickupStores(deps: { locations: Pick<LocationStore, "list">; storeStock: StockLedger }, lines: Need[]): Promise<PickupStore[]> {
  const stores = (await deps.locations.list()).filter(isPickupStore);
  if (!stores.length) return [];
  const want = new Map<string, number>();
  for (const l of lines) want.set(`${l.productId}::${l.size}`, (want.get(`${l.productId}::${l.size}`) ?? 0) + l.quantity);
  const levels = lines.length ? await deps.storeStock.levels({ locationCodes: stores.map((s) => s.code), productIds: [...new Set(lines.map((l) => l.productId))] }) : [];
  const onHand = new Map(levels.map((l) => [`${l.locationCode}::${l.productId}::${l.size}`, l.onHand]));
  return stores
    .map((s) => ({
      code: s.code,
      name: s.name,
      city: s.address.city,
      address: [s.address.line1, s.address.line2, s.address.city, s.address.pincode].filter(Boolean).join(", "),
      available: lines.length > 0 && [...want].every(([k, q]) => (onHand.get(`${s.code}::${k}`) ?? 0) - s.safetyStock >= q),
    }))
    .sort((a, b) => Number(b.available) - Number(a.available) || a.city.localeCompare(b.city) || a.name.localeCompare(b.name));
}

/**
 * The "address" stored on a click & collect order: the store's address with the customer's name and verified phone
 * (so invoices, exports and the order page keep working). Never a delivery address.
 */
export function pickupAddress(store: Location, customer: { name: string | null; phone: string }): Address {
  return {
    id: `pickup_${store.code}`,
    name: (customer.name ?? "").trim().slice(0, 60) || "Customer",
    phone: customer.phone,
    pincode: store.address.pincode,
    line1: `Collect at ${store.name}`.slice(0, 120),
    line2: [store.address.line1, store.address.line2].filter(Boolean).join(", ").slice(0, 120),
    landmark: store.address.landmark ?? "",
    city: store.address.city,
    state: store.address.state as Address["state"],
    type: "other",
    location: null,
  };
}
