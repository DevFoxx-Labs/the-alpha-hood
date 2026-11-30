import { adminError } from "@/lib/admin/http";
import { commerce } from "@/lib/commerce";
import { dbStores } from "@/lib/db";
import { jsonError } from "@/lib/http/guard";
import { resolveTransfers } from "@/lib/stock/transfers";
import { resolveLocations } from "@/lib/locations/store";
import { type LabelDeps, LabelError, resolveLabelJobs } from "./labels";
import { codeIndexFor } from "./resolve";

/** The label service's dependencies for the configured store (own-backend catalogue, or the mock in development). */
export function labelDeps(): LabelDeps {
  const db = dbStores();
  const own = process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null;
  return { commerce, catalog: own, index: codeIndexFor(own, commerce), transfers: resolveTransfers(process.env, commerce.inventory), jobs: resolveLabelJobs(), locations: resolveLocations() };
}

export function labelError(error: unknown): Response {
  if (error instanceof LabelError) return jsonError(error.status, error.status === 429 ? "rate_limited" : "invalid_input", error.message);
  return adminError(error);
}
