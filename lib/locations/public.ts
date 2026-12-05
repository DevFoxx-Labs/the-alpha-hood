import { clickCollectEnabled, isPickupStore } from "@/lib/collect/service";
import { cacheLife, cacheTag } from "next/cache";
import { resolveLocations } from "./store";
import { type Amenity, type DayHours, isPublicLocation, type Location, type LocationAddress, type LocationType, type SpecialDay } from "./types";

/**
 * What the public store locator may show (SL-10/11). An allow-list projection: GSTIN, email, capabilities,
 * safety stock, region, code and ids never leave the server. Warehouses never appear (isPublicLocation).
 */
export const LOCATIONS_TAG = "locations";

export interface PublicStore {
  slug: string;
  name: string;
  type: LocationType;
  temporarilyClosed: boolean;
  reopensOn: string;
  address: LocationAddress;
  geo: { lat: number; lng: number };
  phone: string;
  whatsapp: string;
  hours: (DayHours | null)[];
  /** Only today and later. */
  specialDays: SpecialDay[];
  amenities: Amenity[];
  description: string;
  clickAndCollect: boolean;
}

export function toPublicStore(l: Location, today: string): PublicStore | null {
  if (!isPublicLocation(l) || !l.geo) return null;
  return {
    slug: l.slug,
    name: l.name,
    type: l.type,
    temporarilyClosed: l.status === "temporarily_closed",
    reopensOn: l.status === "temporarily_closed" ? l.reopensOn : "",
    address: l.address,
    geo: l.geo,
    phone: l.phone,
    whatsapp: l.whatsapp,
    hours: l.hours,
    specialDays: l.specialDays.filter((s) => s.to >= today),
    amenities: l.amenities,
    description: l.description,
    // M7c: advertised only while the switch is on and the store is set up for it (same rule as checkout).
    clickAndCollect: clickCollectEnabled() && isPickupStore(l),
  };
}

/** Public stores, sorted by city then name. Never throws: no backend → no stores (the page says so). */
export async function getPublicStores(): Promise<PublicStore[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag(LOCATIONS_TAG);
  try {
    const today = new Date().toISOString().slice(0, 10);
    const list = await resolveLocations().list();
    return list
      .map((l) => toPublicStore(l, today))
      .filter((s): s is PublicStore => s !== null)
      .sort((a, b) => a.address.city.localeCompare(b.address.city) || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export async function getPublicStore(slug: string): Promise<PublicStore | null> {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) return null;
  return (await getPublicStores()).find((s) => s.slug === slug) ?? null;
}

/** Schema.org ClothingStore for a store page (local SEO). */
export function storeJsonLd(s: PublicStore, url: string, brand: string) {
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return {
    "@context": "https://schema.org",
    "@type": "ClothingStore",
    name: `${brand} — ${s.name}`,
    url,
    ...(s.phone ? { telephone: s.phone } : {}),
    address: {
      "@type": "PostalAddress",
      streetAddress: [s.address.line1, s.address.line2].filter(Boolean).join(", "),
      addressLocality: s.address.city,
      addressRegion: s.address.state,
      postalCode: s.address.pincode,
      addressCountry: "IN",
    },
    geo: { "@type": "GeoCoordinates", latitude: s.geo.lat, longitude: s.geo.lng },
    openingHoursSpecification: s.hours.flatMap((h, i) => (h ? [{ "@type": "OpeningHoursSpecification", dayOfWeek: days[i], opens: h.open, closes: h.close }] : [])),
    ...(s.specialDays.length
      ? {
          specialOpeningHoursSpecification: s.specialDays.map((d) => ({
            "@type": "OpeningHoursSpecification",
            validFrom: d.from,
            validThrough: d.to,
            ...(d.closed || !d.hours ? { opens: "00:00", closes: "00:00" } : { opens: d.hours.open, closes: d.hours.close }),
          })),
        }
      : {}),
  };
}
