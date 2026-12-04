import { audit, requireStaff } from "@/lib/admin/auth";
import { adminError, adminWrite, privateJson } from "@/lib/admin/http";
import { resolveAlerts } from "@/lib/alerts/service";
import { CatalogAdminError } from "@/lib/catalog/admin";
import { catalogAdminDeps } from "@/lib/catalog/admin-deps";
import { libraryView, saveLibrary } from "@/lib/cms/lookbook-library-admin";

/**
 * Admin → Lookbooks (LB-D3 / A9). GET `catalog.read`: every library lookbook (drafts too), stock of picked pieces,
 * counts. POST `{ revision, action, slug, … }` (create / save_draft / publish / archive / unarchive / restore /
 * delete): `catalog.write`, same-origin, rate-limited, size-capped, validated on the server, audited; stale → 409.
 */
const readonly = () => new CatalogAdminError("catalog_readonly", "Lookbooks are managed in the commerce platform for this store.", 409);

export async function GET(request: Request) {
  const auth = await requireStaff(request, "catalog.read");
  if (!auth.ok) return auth.response;
  try {
    const deps = catalogAdminDeps();
    if (!deps) throw readonly();
    return privateJson(await libraryView(deps, resolveAlerts()));
  } catch (error) {
    return adminError(error);
  }
}

export async function POST(request: Request) {
  const w = await adminWrite(request, "catalog.write", "lookbooks", 65_536);
  if (!w.ok) return w.response;
  try {
    const deps = catalogAdminDeps();
    if (!deps) throw readonly();
    const r = await saveLibrary(deps, w.body);
    await audit(w, `content.lookbook.${r.summary.action}`, r.summary.slug, { revision: r.revision });
    return privateJson({ revision: r.revision });
  } catch (error) {
    return adminError(error);
  }
}
