import { audit, requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posError, reportDeps } from "@/lib/pos/http";
import { gstCsv, gstReport } from "@/lib/pos/reports";

/**
 * POS-RPT-05 GET `?store=PUN-01&month=2026-12[&format=csv]` — a store's GST month (B2C rate-wise, B2B invoice-wise,
 * HSN, credit notes, document series). `reports.read`; the CSV download is audited and limited to 10 per hour.
 * Formula-safe cells. CA to confirm the GSTR-1 format.
 */
export async function GET(request: Request) {
  const auth = await requireStaff(request, "reports.read");
  if (!auth.ok) return auth.response;
  const q = new URL(request.url).searchParams;
  const store = q.get("store") ?? "";
  const month = q.get("month") ?? "";
  if (!/^[A-Z]{2,4}-\d{2}$/.test(store) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return jsonError(422, "invalid_input", "Choose a store and a month.");
  try {
    const g = await gstReport(reportDeps(), store, month);
    if (q.get("format") !== "csv") return privateJson(g);
    if (!(await rateLimiter.hit(`admin-export:${auth.staff.id}`, 10, 60 * 60_000)).ok) return jsonError(429, "rate_limited", "Too many exports.");
    await audit(auth, "report.pos_gst_csv", `store:${store}`, { month });
    return new Response(gstCsv(g), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="gst-${store}-${month}.csv"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return posError(error);
  }
}
