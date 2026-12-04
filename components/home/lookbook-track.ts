"use client";

import { track } from "@/lib/analytics/client";
import type { BROWSER_EVENT_KINDS, LookbookLayout } from "@/lib/cms/lookbook-stats";

type BrowserKind = (typeof BROWSER_EVENT_KINDS)[number];

/**
 * LB-D4: one runway lookbook interaction → GA4 (via `track`, which checks consent itself) and our own look counts
 * (`POST /api/lookbook/events`, sent only when `analyticsAllowed` — `useConsent().allowed("analytics")` — and the
 * server checks the cookie again). Nothing is queued or stored before consent. Fire-and-forget: a failed count never
 * affects shopping. Our counts use the look's stable `key` (survives reordering); GA4 gets the number shown.
 */
export function trackLookbook(layout: LookbookLayout, number: number, key: string, kind: BrowserKind, analyticsAllowed: boolean): void {
  if (typeof window === "undefined") return;
  track("lookbook_interaction", { layout, look: number, action: kind });
  if (!analyticsAllowed) return;
  try {
    void fetch("/api/lookbook/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ layout, look: key, kind }),
      keepalive: true,
      credentials: "same-origin",
    }).catch(() => {});
  } catch {
    // ignore
  }
}
