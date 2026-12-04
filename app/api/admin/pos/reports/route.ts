import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posError, reportDeps } from "@/lib/pos/http";
import { cashReport, commissionReport, exceptionsReport, parsePeriod, salesReport } from "@/lib/pos/reports";

/**
 * POS-RPT-02/03/04/06 GET `?kind=sales|cash|exceptions|commission&store=&from=&to=` — store reports (`reports.read`),
 * at most 93 days. Read-only. 60 / min per staff member (each one reads up to 1,000 bills).
 */
export async function GET(request: Request) {
  const auth = await requireStaff(request, "reports.read");
  if (!auth.ok) return auth.response;
  if (!(await rateLimiter.hit(`admin-pos-reports:${auth.staff.id}`, 60, 60_000)).ok) return jsonError(429, "rate_limited", "Too many requests.");
  const q = new URL(request.url).searchParams;
  const p = parsePeriod({ store: q.get("store"), from: q.get("from"), to: q.get("to") });
  try {
    const deps = reportDeps();
    const kind = q.get("kind");
    const data = kind === "cash" ? await cashReport(deps, p) : kind === "exceptions" ? await exceptionsReport(deps, p) : kind === "commission" ? await commissionReport(deps, p) : await salesReport(deps, p);
    return privateJson(data);
  } catch (error) {
    return posError(error);
  }
}
