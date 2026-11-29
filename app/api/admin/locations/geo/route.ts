import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { inIndia, locatePincode, reverseGeocode } from "@/lib/geo/geocode";
import { jsonError } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";

/**
 * Admin store form helpers (LOC-01, SL-01). `locations.write` only — never a free public geocoder.
 * - `?lat=&lng=` → address suggestion for the store's pin (pincode, city, state, area), e.g. after
 *   "Use current location" while standing in the shop.
 * - `?pincode=` → where to centre the map before a pin is placed.
 * Rate-limited per staff member and per IP; the coordinates are used for this one lookup and not stored here.
 */
export async function GET(request: Request) {
  const auth = await requireStaff(request, "locations.write");
  if (!auth.ok) return auth.response;
  const perIp = await rateLimiter.hit(`admin-geo:ip:${auth.ip}`, 30, 60_000);
  const perStaff = await rateLimiter.hit(`admin-geo:staff:${auth.staff.id}`, 300, 86_400_000);
  if (!perIp.ok || !perStaff.ok) return jsonError(429, "rate_limited", "Too many lookups. Wait a moment.");
  const q = new URL(request.url).searchParams;

  const pincode = q.get("pincode");
  if (pincode !== null) {
    if (!/^[1-9]\d{5}$/.test(pincode)) return jsonError(422, "invalid_input", "Enter a valid 6-digit pincode.");
    return privateJson({ position: await locatePincode(pincode) });
  }

  const lat = Number(q.get("lat"));
  const lng = Number(q.get("lng"));
  if (!q.has("lat") || !q.has("lng") || !inIndia(lat, lng)) return jsonError(422, "invalid_input", "Place the pin inside India.");
  return privateJson({ suggestion: await reverseGeocode(lat, lng) });
}
