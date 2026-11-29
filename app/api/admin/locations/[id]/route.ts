import { audit, requireStaff } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { locationAudit, locationError, refreshLocator } from "@/lib/locations/http";
import { LOCATION_ID_RE, resolveLocations, updateLocation } from "@/lib/locations/store";
import { asObject } from "@/lib/validation";

/**
 * One location. GET (`locations.read`). PUT (`locations.write`, audited) `{ version, draft }` — the version the
 * editor loaded; someone else saved first → 409 (reload). `code` can't be changed.
 */
export async function GET(request: Request, { params }: RouteContext<"/api/admin/locations/[id]">) {
  const auth = await requireStaff(request, "locations.read");
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!LOCATION_ID_RE.test(id)) return jsonError(404, "not_found", "Location not found.");
  try {
    const l = await resolveLocations().get(id);
    return l ? privateJson({ location: l }) : jsonError(404, "not_found", "Location not found.");
  } catch (error) {
    return locationError(error);
  }
}

export async function PUT(request: Request, { params }: RouteContext<"/api/admin/locations/[id]">) {
  const w = await adminWrite(request, "locations.write", "locations", 16_384);
  if (!w.ok) return w.response;
  const { id } = await params;
  if (!LOCATION_ID_RE.test(id)) return jsonError(404, "not_found", "Location not found.");
  try {
    const store = resolveLocations();
    if (!(await store.get(id))) return jsonError(404, "not_found", "Location not found.");
    const body = asObject(w.body);
    const saved = await updateLocation(store, id, { version: body.version, draft: body.draft });
    if (!saved) return jsonError(409, "stale", "Someone else saved this location. Reload to see their changes.");
    refreshLocator();
    await audit(w, "locations.update", `location:${id}`, locationAudit(saved));
    return privateJson({ location: saved });
  } catch (error) {
    return locationError(error);
  }
}
