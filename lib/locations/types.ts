import { type GeoPoint, INDIAN_STATES } from "@/lib/checkout/address-types";

/**
 * Locations (OMNICHANNEL.md §1, LOC-01): every place stock can sit — the warehouse, stores, outlets, kiosks,
 * pop-ups. Pure types + validation, safe to import from client forms (no Node or database imports).
 *
 * Rules that live here (one place for the admin API, the store locator and later the POS):
 * - `code` is short, upper-case and **never changes** after creation (it becomes part of invoice numbers).
 * - A warehouse is never public and never sells at a counter.
 * - The default warehouse `WH-01` (the online store's stock) can't be closed or stop fulfilling online orders.
 * - A location shows on the public store locator only when it is a public type, `showOnLocator` is on, it has a
 *   map pin and address, and it is `active` or `temporarily_closed`.
 */
export const LOCATION_TYPES = ["warehouse", "store", "outlet", "kiosk", "popup", "shop_in_shop"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

export const LOCATION_STATUSES = ["planned", "active", "temporarily_closed", "closed"] as const;
export type LocationStatus = (typeof LOCATION_STATUSES)[number];

export const AMENITIES = ["trial_rooms", "parking", "wheelchair_access", "card_upi", "alterations"] as const;
export type Amenity = (typeof AMENITIES)[number];

export const TYPE_LABEL: Record<LocationType, string> = {
  warehouse: "Warehouse",
  store: "Store",
  outlet: "Outlet",
  kiosk: "Kiosk",
  popup: "Pop-up",
  shop_in_shop: "Shop-in-shop",
};
export const STATUS_LABEL: Record<LocationStatus, string> = {
  planned: "Planned",
  active: "Open",
  temporarily_closed: "Temporarily closed",
  closed: "Closed",
};
export const AMENITY_LABEL: Record<Amenity, string> = {
  trial_rooms: "Trial rooms",
  parking: "Parking",
  wheelchair_access: "Wheelchair access",
  card_upi: "Card & UPI",
  alterations: "Alterations",
};
export const DAY_LABEL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The online store's stock. Created automatically; the web store sells from it. */
export const DEFAULT_WAREHOUSE_CODE = "WH-01";

export interface DayHours {
  /** "HH:MM", 24 h, store-local (IST). */
  open: string;
  close: string;
}

export interface SpecialDay {
  /** "YYYY-MM-DD" (inclusive range). */
  from: string;
  to: string;
  closed: boolean;
  /** Used when not closed. */
  hours: DayHours | null;
  note: string;
}

export interface LocationAddress {
  line1: string;
  line2: string;
  landmark: string;
  city: string;
  state: (typeof INDIAN_STATES)[number];
  pincode: string;
}

export interface LocationCapabilities {
  /** Sells at a counter (POS). Never true for a warehouse. */
  sellsInStore: boolean;
  /** Its stock may ship online orders. Only the default warehouse is used until ship-from-store ships (OMNI-M3). */
  fulfilsOnline: boolean;
  clickAndCollect: boolean;
  /** Takes returns, including online orders (BORIS). */
  acceptsReturns: boolean;
}

export interface LocationDraft {
  name: string;
  type: LocationType;
  status: LocationStatus;
  region: string;
  address: LocationAddress;
  geo: GeoPoint | null;
  /** Public business numbers / mailbox — never a staff member's personal number. */
  phone: string;
  whatsapp: string;
  email: string;
  gstin: string;
  /** Index 0 = Sunday. null = closed that weekday. */
  hours: (DayHours | null)[];
  specialDays: SpecialDay[];
  capabilities: LocationCapabilities;
  /** Units per size kept back from online orders when the location fulfils online (INV-03). */
  safetyStock: number;
  showOnLocator: boolean;
  description: string;
  amenities: Amenity[];
  /** Shown while temporarily closed ("YYYY-MM-DD"), or "". */
  reopensOn: string;
}

export interface Location extends LocationDraft {
  id: string;
  code: string;
  /** URL part of the public store page; derived from city + name, unique. */
  slug: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export class LocationInputError extends Error {
  constructor(public readonly fields: Record<string, string>) {
    super(Object.values(fields)[0] ?? "Invalid location");
    this.name = "LocationInputError";
  }
}

export const LOCATION_CODE_RE = /^[A-Z]{2,4}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const PHONE_RE = /^\+91[6-9]\d{9}$/;
const LANDLINE_RE = /^\+91[1-9]\d{9}$/;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PUBLIC_TYPES: readonly LocationType[] = ["store", "outlet", "kiosk", "popup", "shop_in_shop"];
const MAX_SPECIAL_DAYS = 40;

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max + 1) : "");
const bool = (v: unknown): boolean => v === true;
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** "98765 43210" / "+91-98765-43210" / "02212345678" → "+919876543210" (mobile or landline with STD code), or null. */
export function normaliseBusinessPhone(v: string): string | null {
  let d = v.replace(/[\s()-]/g, "");
  if (d === "") return "";
  if (d.startsWith("+91")) d = d.slice(3);
  else if (d.startsWith("0")) d = d.slice(1);
  if (!/^\d{10}$/.test(d)) return null;
  const e164 = `+91${d}`;
  return PHONE_RE.test(e164) || LANDLINE_RE.test(e164) ? e164 : null;
}

function hoursOf(v: unknown, path: string, errors: Record<string, string>): DayHours | null {
  if (v === null || v === undefined) return null;
  const o = v as Record<string, unknown>;
  const open = str(o.open, 5);
  const close = str(o.close, 5);
  if (!TIME_RE.test(open) || !TIME_RE.test(close)) {
    errors[path] = "Use 24-hour times like 10:00 and 21:30.";
    return null;
  }
  if (minutes(close) <= minutes(open)) {
    errors[path] = "Closing time must be after opening time.";
    return null;
  }
  return { open, close };
}

/** Server-side allow-list validation (also used by the admin form for instant hints). Throws LocationInputError. */
export function parseLocationDraft(raw: unknown, ctx: { isDefaultWarehouse?: boolean } = {}): LocationDraft {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const errors: Record<string, string> = {};

  const name = str(b.name, 80);
  if (name.length < 2 || name.length > 80) errors.name = "Name: 2–80 characters.";
  const type = oneOf(b.type, LOCATION_TYPES);
  if (!type) errors.type = "Choose a type.";
  const status = oneOf(b.status, LOCATION_STATUSES);
  if (!status) errors.status = "Choose a status.";
  const region = str(b.region, 40);
  if (region.length > 40) errors.region = "Region: up to 40 characters.";

  const a = (b.address && typeof b.address === "object" ? b.address : {}) as Record<string, unknown>;
  const address = {
    line1: str(a.line1, 120),
    line2: str(a.line2, 120),
    landmark: str(a.landmark, 80),
    city: str(a.city, 60),
    state: oneOf(a.state, INDIAN_STATES) ?? ("" as LocationAddress["state"]),
    pincode: str(a.pincode, 6),
  };
  if (address.line1.length < 5 || address.line1.length > 120) errors["address.line1"] = "Address line 1: 5–120 characters.";
  if (address.line2.length > 120) errors["address.line2"] = "Address line 2: up to 120 characters.";
  if (address.landmark.length > 80) errors["address.landmark"] = "Landmark: up to 80 characters.";
  if (address.city.length < 2 || address.city.length > 60) errors["address.city"] = "City: 2–60 characters.";
  if (!address.state) errors["address.state"] = "Choose the state.";
  if (!/^[1-9]\d{5}$/.test(address.pincode)) errors["address.pincode"] = "Pincode: 6 digits.";

  let geo: GeoPoint | null = null;
  if (b.geo !== null && b.geo !== undefined) {
    const g = b.geo as Record<string, unknown>;
    const lat = typeof g.lat === "number" ? g.lat : NaN;
    const lng = typeof g.lng === "number" ? g.lng : NaN;
    // India's bounding box (same box as lib/geo/geocode.ts inIndia, kept here so the client can use it).
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 6 || lat > 37.6 || lng < 68 || lng > 97.5) errors.geo = "Place the pin inside India.";
    else geo = { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
  }

  const phone = normaliseBusinessPhone(str(b.phone, 20));
  if (phone === null) errors.phone = "Phone: a 10-digit Indian number (mobile or landline with STD code).";
  const whatsapp = normaliseBusinessPhone(str(b.whatsapp, 20));
  if (whatsapp === null || (whatsapp !== "" && !PHONE_RE.test(whatsapp))) errors.whatsapp = "WhatsApp: a 10-digit mobile number.";
  const email = str(b.email, 254).toLowerCase();
  if (email !== "" && (!EMAIL_RE.test(email) || email.length > 254)) errors.email = "Enter a valid email address.";
  const gstin = str(b.gstin, 15).toUpperCase();
  if (gstin !== "" && !GSTIN_RE.test(gstin)) errors.gstin = "GSTIN: 15 characters, e.g. 27ABCDE1234F1Z5.";

  const rawHours = Array.isArray(b.hours) ? b.hours : [];
  const hours: (DayHours | null)[] = [];
  for (let i = 0; i < 7; i++) hours.push(hoursOf(rawHours[i], `hours.${i}`, errors));

  const rawSpecial = Array.isArray(b.specialDays) ? b.specialDays : [];
  if (rawSpecial.length > MAX_SPECIAL_DAYS) errors.specialDays = `Up to ${MAX_SPECIAL_DAYS} special days.`;
  const specialDays: SpecialDay[] = rawSpecial.slice(0, MAX_SPECIAL_DAYS).map((v, i) => {
    const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    const from = str(o.from, 10);
    const to = str(o.to, 10) || from;
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || to < from) errors[`specialDays.${i}`] = "Dates as YYYY-MM-DD, end on or after start.";
    const closed = o.closed !== false;
    const h = closed ? null : hoursOf(o.hours, `specialDays.${i}`, errors);
    const note = str(o.note, 60);
    if (note.length > 60) errors[`specialDays.${i}`] = "Note: up to 60 characters.";
    return { from, to, closed, hours: h, note };
  });

  const c = (b.capabilities && typeof b.capabilities === "object" ? b.capabilities : {}) as Record<string, unknown>;
  const capabilities: LocationCapabilities = {
    sellsInStore: bool(c.sellsInStore),
    fulfilsOnline: bool(c.fulfilsOnline),
    clickAndCollect: bool(c.clickAndCollect),
    acceptsReturns: bool(c.acceptsReturns),
  };
  const safetyStock = typeof b.safetyStock === "number" && Number.isInteger(b.safetyStock) ? b.safetyStock : -1;
  if (safetyStock < 0 || safetyStock > 20) errors.safetyStock = "Safety stock: 0–20 units per size.";

  let showOnLocator = bool(b.showOnLocator);
  const description = str(b.description, 400);
  if (description.length > 400) errors.description = "Description: up to 400 characters.";
  const amenities = [...new Set((Array.isArray(b.amenities) ? b.amenities : []).map((x) => oneOf(x, AMENITIES)).filter((x): x is Amenity => x !== null))];
  const reopensOn = str(b.reopensOn, 10);
  if (reopensOn !== "" && !DATE_RE.test(reopensOn)) errors.reopensOn = "Reopening date as YYYY-MM-DD.";

  if (type === "warehouse") {
    // Never public, never a counter: a warehouse address on the locator is a theft risk (OMNICHANNEL.md §8).
    if (showOnLocator) errors.showOnLocator = "A warehouse is never shown on the store locator.";
    if (capabilities.sellsInStore) errors["capabilities.sellsInStore"] = "A warehouse doesn't sell at a counter.";
    if (capabilities.clickAndCollect) errors["capabilities.clickAndCollect"] = "Click & collect needs a store.";
    showOnLocator = false;
  }
  if (showOnLocator && !geo) errors.geo = "Place the pin on the map to show this location on the store locator.";
  if (ctx.isDefaultWarehouse) {
    if (type !== "warehouse") errors.type = `${DEFAULT_WAREHOUSE_CODE} is the online store's warehouse and stays a warehouse.`;
    if (status !== "active") errors.status = `${DEFAULT_WAREHOUSE_CODE} ships every online order; it can't be closed.`;
    if (!capabilities.fulfilsOnline) errors["capabilities.fulfilsOnline"] = `${DEFAULT_WAREHOUSE_CODE} ships every online order.`;
  }

  if (Object.keys(errors).length) throw new LocationInputError(errors);
  return {
    name,
    type: type!,
    status: status!,
    region,
    address,
    geo,
    phone: phone!,
    whatsapp: whatsapp!,
    email,
    gstin,
    hours,
    specialDays,
    capabilities,
    safetyStock,
    showOnLocator,
    description,
    amenities,
    reopensOn: status === "temporarily_closed" ? reopensOn : "",
  };
}

/** Validates a new location code ("MUM-01"). Throws LocationInputError. */
export function parseLocationCode(v: unknown): string {
  const code = typeof v === "string" ? v.trim().toUpperCase() : "";
  if (!LOCATION_CODE_RE.test(code)) throw new LocationInputError({ code: "Code: 2–4 letters, a dash and 2 digits, e.g. MUM-01." });
  return code;
}

/** "Bandra West" in "Mumbai" → "mumbai-bandra-west". ASCII only (Unicode lookalikes can't spoof a store URL). */
export function locationSlug(city: string, name: string): string {
  const s = `${city} ${name}`
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70)
    .replace(/-+$/g, "");
  return s || "store";
}

/** Is this location listed on the public store locator? (Server filter + tests; never trust the client.) */
export function isPublicLocation(l: Pick<Location, "type" | "status" | "showOnLocator" | "geo">): boolean {
  return PUBLIC_TYPES.includes(l.type) && l.showOnLocator && l.geo !== null && (l.status === "active" || l.status === "temporarily_closed");
}

/** A blank form / the default warehouse's starting values. */
export function emptyDraft(type: LocationType = "store"): LocationDraft {
  const day: DayHours = { open: "11:00", close: "21:00" };
  return {
    name: "",
    type,
    status: type === "warehouse" ? "active" : "planned",
    region: "",
    address: { line1: "", line2: "", landmark: "", city: "", state: "" as LocationAddress["state"], pincode: "" },
    geo: null,
    phone: "",
    whatsapp: "",
    email: "",
    gstin: "",
    hours: type === "warehouse" ? [null, { open: "09:30", close: "18:30" }, { open: "09:30", close: "18:30" }, { open: "09:30", close: "18:30" }, { open: "09:30", close: "18:30" }, { open: "09:30", close: "18:30" }, { open: "09:30", close: "18:30" }] : [day, day, day, day, day, day, day],
    specialDays: [],
    capabilities: { sellsInStore: type !== "warehouse", fulfilsOnline: type === "warehouse", clickAndCollect: false, acceptsReturns: type !== "warehouse" },
    safetyStock: 1,
    showOnLocator: false,
    description: "",
    amenities: [],
    reopensOn: "",
  };
}
