import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { posError } from "@/lib/pos/http";
import { resolveDeposits } from "@/lib/pos/records-store";

/** POS-SHIFT-04 / POS-RPT-03 GET `?store=&status=` — bank deposits of store cash (`reports.read`). */
const CODE_RE = /^[A-Z]{2,4}-\d{2}$/;

export async function GET(request: Request) {
  const auth = await requireStaff(request, "reports.read");
  if (!auth.ok) return auth.response;
  const q = new URL(request.url).searchParams;
  const store = q.get("store") ?? "";
  const status = q.get("status") ?? "";
  try {
    const deposits = await resolveDeposits().list({
      storeCode: CODE_RE.test(store) ? store : undefined,
      status: status === "recorded" || status === "reconciled" || status === "disputed" ? status : undefined,
      limit: 300,
    });
    return privateJson({ deposits });
  } catch (error) {
    return posError(error);
  }
}
