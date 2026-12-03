import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { posError } from "@/lib/pos/http";
import { resolvePosReturns } from "@/lib/pos/return-store";

/** POS-RET-04 GET `?store=` — counter returns / GST credit notes (`reports.read`), newest first. Read-only. */
const CODE_RE = /^[A-Z]{2,4}-\d{2}$/;

export async function GET(request: Request) {
  const auth = await requireStaff(request, "reports.read");
  if (!auth.ok) return auth.response;
  const store = new URL(request.url).searchParams.get("store") ?? "";
  try {
    return privateJson({ returns: await resolvePosReturns().list({ storeCode: CODE_RE.test(store) ? store : undefined, limit: 500 }) });
  } catch (error) {
    return posError(error);
  }
}
