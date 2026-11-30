import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { LABEL_JOB_ID_RE, resolveLabelJobs } from "@/lib/codes/labels";
import { labelError } from "@/lib/codes/labels-http";

/** One label job, for the print page (`catalog.labels`). Reading it again (a reprint) prints the same tags. */
export async function GET(request: Request, { params }: RouteContext<"/api/admin/labels/[id]">) {
  const auth = await requireStaff(request, "catalog.labels");
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!LABEL_JOB_ID_RE.test(id)) return jsonError(404, "not_found", "Label job not found.");
  try {
    const job = await resolveLabelJobs().get(id);
    return job ? privateJson({ job }) : jsonError(404, "not_found", "Label job not found.");
  } catch (error) {
    return labelError(error);
  }
}
