import { revalidateTag } from "next/cache";
import { adminError } from "@/lib/admin/http";
import { PRIVATE_NO_STORE } from "@/lib/http/guard";
import type { Location } from "./types";
import { LocationInputError } from "./types";

/** Field errors → 422 with `fields` (the admin form shows them next to each input); everything else as usual. */
export function locationError(error: unknown): Response {
  if (error instanceof LocationInputError) {
    return Response.json({ error: { code: "invalid_input", message: error.message, fields: error.fields } }, { status: 422, headers: PRIVATE_NO_STORE });
  }
  return adminError(error);
}

/** Short, non-personal audit summary of a location change. */
export function locationAudit(l: Location): Record<string, string | number | boolean> {
  return { code: l.code, type: l.type, status: l.status, public: l.showOnLocator, version: l.version };
}

/** After an admin save: the store locator pages refresh in the background (stale-while-revalidate). */
export function refreshLocator(): void {
  try {
    revalidateTag("locations", "max");
  } catch {
    // Outside a Next.js request (tests, scripts) there is no page cache to refresh.
  }
}
