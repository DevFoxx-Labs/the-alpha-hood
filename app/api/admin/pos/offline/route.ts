import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { packSummary } from "@/lib/pos/offline";
import { resolveOffline } from "@/lib/pos/offline-store";
import { posError } from "@/lib/pos/http";

/** POS-M7d GET `?store=` — offline packs (numbers, synced, missing). `reports.read`; no price lists. */
export async function GET(request: Request) {
  const auth = await requireStaff(request, "reports.read");
  if (!auth.ok) return auth.response;
  const store = new URL(request.url).searchParams.get("store");
  try {
    const packs = await resolveOffline().list({ storeCode: store && /^[A-Z]{2,4}-\d{2}$/.test(store) ? store : undefined, limit: 200 });
    return privateJson({ packs: packs.map(packSummary) });
  } catch (error) {
    return posError(error);
  }
}
