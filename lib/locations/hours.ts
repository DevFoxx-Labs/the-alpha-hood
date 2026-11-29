import type { DayHours, SpecialDay } from "./types";

/**
 * Opening-hours maths for the store locator (SL-10/11). Pure and time-zone explicit: stores are in India, so "now"
 * is converted to IST (UTC+5:30, no daylight saving) before comparing with the stored "HH:MM" times.
 */
const IST_OFFSET_MS = 330 * 60_000;

export interface IstNow {
  /** "YYYY-MM-DD" in IST. */
  date: string;
  /** 0 = Sunday. */
  weekday: number;
  /** Minutes since IST midnight. */
  minutes: number;
}

export function istNow(now: Date = new Date()): IstNow {
  const d = new Date(now.getTime() + IST_OFFSET_MS);
  return { date: d.toISOString().slice(0, 10), weekday: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** "21:30" → "9:30 pm". */
export function formatTime(t: string): string {
  const h = Number(t.slice(0, 2));
  const m = t.slice(3, 5);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m === "00" ? "" : `:${m}`} ${h < 12 ? "am" : "pm"}`;
}

/** Hours that apply on an IST date (a special day wins over the weekly hours). null = closed. */
export function hoursOn(date: string, weekday: number, hours: (DayHours | null)[], special: SpecialDay[]): { hours: DayHours | null; note: string } {
  const s = special.find((x) => date >= x.from && date <= x.to);
  if (s) return { hours: s.closed ? null : s.hours, note: s.note };
  return { hours: hours[weekday] ?? null, note: "" };
}

export type OpenState = { open: true; label: string } | { open: false; label: string };

/** "Open · closes 9 pm" / "Closed · opens 11 am" / "Closed today · Diwali". */
export function openState(hours: (DayHours | null)[], special: SpecialDay[], now: Date = new Date()): OpenState {
  const t = istNow(now);
  const today = hoursOn(t.date, t.weekday, hours, special);
  if (today.hours && t.minutes >= mins(today.hours.open) && t.minutes < mins(today.hours.close)) {
    return { open: true, label: `Open · closes ${formatTime(today.hours.close)}` };
  }
  if (today.hours && t.minutes < mins(today.hours.open)) return { open: false, label: `Closed · opens ${formatTime(today.hours.open)}` };
  // Find the next open day (within a week).
  for (let i = 1; i <= 7; i++) {
    const d = new Date(Date.parse(`${t.date}T00:00:00Z`) + i * 86_400_000);
    const next = hoursOn(d.toISOString().slice(0, 10), d.getUTCDay(), hours, special);
    if (next.hours) {
      const day = i === 1 ? "tomorrow" : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
      return { open: false, label: `Closed${today.note ? ` · ${today.note}` : ""} · opens ${day} ${formatTime(next.hours.open)}` };
    }
  }
  return { open: false, label: "Closed" };
}

/** Great-circle distance in km (haversine). Used on the device only — the customer's position never leaves it. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Directions link (opens the maps app) for a pin. Only fixed https hosts. */
export function directionsUrl(geo: { lat: number; lng: number }): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${geo.lat.toFixed(6)},${geo.lng.toFixed(6)}`;
}
