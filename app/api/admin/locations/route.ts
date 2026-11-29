import { audit, requireStaff } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { locks } from "@/lib/concurrency/lock";
import { locationAudit, locationError, refreshLocator } from "@/lib/locations/http";
import { createLocation, listLocations, resolveLocations } from "@/lib/locations/store";
import { asObject } from "@/lib/validation";

/**
 * Admin → Stores & locations (OMNI-M0, LOC-01).
 * GET (`locations.read`): every location, the default warehouse created if missing.
 * POST (`locations.write`, audited) `{ code, draft }`: a new warehouse / store / outlet. The code never changes later.
 */
export async function GET(request: Request) {
  const auth = await requireStaff(request, "locations.read");
  if (!auth.ok) return auth.response;
  try {
    return privateJson({ locations: await listLocations(resolveLocations()) });
  } catch (error) {
    return locationError(error);
  }
}

export async function POST(request: Request) {
  const w = await adminWrite(request, "locations.write", "locations", 16_384);
  if (!w.ok) return w.response;
  try {
    const body = asObject(w.body);
    const created = await locks.run("admin:locations", () => createLocation(resolveLocations(), { code: body.code, draft: body.draft }));
    refreshLocator();
    await audit(w, "locations.create", `location:${created.id}`, locationAudit(created));
    return privateJson({ location: created }, { status: 201 });
  } catch (error) {
    return locationError(error);
  }
}
