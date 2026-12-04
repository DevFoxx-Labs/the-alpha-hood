/**
 * LB-D4: how each runway look performs — counts only. Recorded only for visitors who accepted analytics cookies
 * (checked on the server from `ah_consent`, as well as in the browser). NO personal data: no IP, user agent, visitor
 * id, cookie value, product or order — only the layout, the look number, the kind of event and a count.
 *
 * Per-process counters, like the RUM buffer (lib/rum/store.ts): they reset when the server restarts and are not
 * shared between instances. Moving them to the database is logged in docs/known-gaps.md.
 */
export const LOOKBOOK_EVENT_KINDS = ["view", "piece", "add", "share", "save"] as const;
export type LookbookEventKind = (typeof LOOKBOOK_EVENT_KINDS)[number];
/** Where the lookbook is: a homepage layout, or a library page `lb-<slug>` (LB-D3). */
export type LookbookLayout = "store" | "drop" | `lb-${string}`;
const KEY_RE = /^lb-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isKey = (v: unknown): v is LookbookLayout => v === "store" || v === "drop" || (typeof v === "string" && v.length <= 53 && KEY_RE.test(v));

export interface LookbookEvent {
  layout: LookbookLayout;
  /** The number shown on the stage (1–999). */
  look: number;
  kind: LookbookEventKind;
}

export type LookbookCounts = Record<LookbookEventKind, number>;

/** Parses a request body into an event; anything else = null (dropped, never an error that leaks why). */
export function parseLookbookEvent(body: unknown): LookbookEvent | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((k) => k !== "layout" && k !== "look" && k !== "kind")) return null;
  if (!isKey(b.layout)) return null;
  if (typeof b.look !== "number" || !Number.isSafeInteger(b.look) || b.look < 1 || b.look > 999) return null;
  if (typeof b.kind !== "string" || !(LOOKBOOK_EVENT_KINDS as readonly string[]).includes(b.kind)) return null;
  return { layout: b.layout, look: b.look, kind: b.kind as LookbookEventKind };
}

/** At most this many (layout, look) rows; 2 layouts × 999 numbers fit, so this only guards memory. */
const MAX_ROWS = 2_000;
const g = globalThis as unknown as { __alpha_hood_lookbook_stats?: { since: number; rows: Map<string, LookbookCounts> } };
const state = () => (g.__alpha_hood_lookbook_stats ??= { since: Date.now(), rows: new Map() });
const empty = (): LookbookCounts => ({ view: 0, piece: 0, add: 0, share: 0, save: 0 });

export function recordLookbookEvent(e: LookbookEvent): void {
  const s = state();
  const key = `${e.layout}:${e.look}`;
  let row = s.rows.get(key);
  if (!row) {
    if (s.rows.size >= MAX_ROWS) return;
    row = empty();
    s.rows.set(key, row);
  }
  row[e.kind] += 1;
}

export interface LookbookStatsRow extends LookbookCounts {
  look: number;
  /** Adds to bag per 100 views (0 when no views). */
  addRate: number;
}

export function lookbookStats(): { since: string; store: LookbookStatsRow[]; drop: LookbookStatsRow[]; pages: Record<string, LookbookStatsRow[]> } {
  const s = state();
  const out: { store: LookbookStatsRow[]; drop: LookbookStatsRow[] } = { store: [], drop: [] };
  const pages: [string, LookbookStatsRow[]][] = [];
  for (const [key, c] of s.rows) {
    const cut = key.lastIndexOf(":");
    const layout = key.slice(0, cut);
    const row = { look: Number(key.slice(cut + 1)), ...c, addRate: c.view ? Math.round((c.add / c.view) * 1000) / 10 : 0 };
    if (layout === "store") out.store.push(row);
    else if (layout === "drop") out.drop.push(row);
    else {
      const slug = layout.slice(3);
      const page = pages.find(([k]) => k === slug);
      if (page) page[1].push(row);
      else pages.push([slug, [row]]);
    }
  }
  const byLook = (a: LookbookStatsRow, b: LookbookStatsRow) => a.look - b.look;
  out.store.sort(byLook);
  out.drop.sort(byLook);
  for (const [, rows] of pages) rows.sort(byLook);
  return { since: new Date(s.since).toISOString(), ...out, pages: Object.fromEntries(pages) };
}

/** Tests only. */
export function resetLookbookStats(): void {
  g.__alpha_hood_lookbook_stats = { since: Date.now(), rows: new Map() };
}
