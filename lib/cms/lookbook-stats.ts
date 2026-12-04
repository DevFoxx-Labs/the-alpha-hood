import { dbStores } from "@/lib/db";
import { devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";

/**
 * LB-D4: how each runway look performs — counts only. Recorded only for visitors who accepted analytics cookies
 * (checked on the server from `ah_consent`, as well as in the browser). NO personal data: no IP, user agent, visitor
 * id, cookie value or customer — only where the lookbook is, the look's stable key, the kind of event and a count.
 * "order" = an order that holds every piece of the look (counted after the order is placed, no customer data).
 *
 * Stored in the database (`lookbook_counts`: one row per place + look + kind, atomic increments) on the own backend;
 * an in-memory store in development / tests; none in production without a database (counts are then dropped — never
 * an error for the shopper).
 */
export const LOOKBOOK_EVENT_KINDS = ["view", "piece", "add", "share", "save", "order"] as const;
export type LookbookEventKind = (typeof LOOKBOOK_EVENT_KINDS)[number];
/** Kinds a browser may send (orders are counted only by the server). */
export const BROWSER_EVENT_KINDS = ["view", "piece", "add", "share", "save"] as const;

/** Where the lookbook is: a homepage layout, or a library page `lb-<slug>` (LB-D3). */
export type LookbookLayout = "store" | "drop" | `lb-${string}`;
const PLACE_RE = /^lb-[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isPlace = (v: unknown): v is LookbookLayout => v === "store" || v === "drop" || (typeof v === "string" && v.length <= 53 && PLACE_RE.test(v));
/** A look's stable key (lib/cms/homepage.ts `lookKey`). */
export const LOOK_KEY_RE = /^[a-z0-9]{10}$/;

export interface LookbookEvent {
  layout: LookbookLayout;
  /** The look's stable key (survives reordering). */
  look: string;
  kind: LookbookEventKind;
}

export type LookbookCounts = Record<LookbookEventKind, number>;

/** Parses a browser request body into an event; anything else = null (dropped, never an error that leaks why). */
export function parseLookbookEvent(body: unknown): LookbookEvent | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((k) => k !== "layout" && k !== "look" && k !== "kind")) return null;
  if (!isPlace(b.layout)) return null;
  if (typeof b.look !== "string" || !LOOK_KEY_RE.test(b.look)) return null;
  if (typeof b.kind !== "string" || !(BROWSER_EVENT_KINDS as readonly string[]).includes(b.kind)) return null;
  return { layout: b.layout, look: b.look, kind: b.kind as LookbookEventKind };
}

export interface LookbookStatsRow extends LookbookCounts {
  /** The look's stable key. */
  key: string;
  /** Adds to bag per 100 views (0 when no views). */
  addRate: number;
}

export interface LookbookCountRow {
  place: string;
  look: string;
  kind: LookbookEventKind;
  count: number;
}

/** The counter store — implemented for MySQL, PostgreSQL, MongoDB (lib/db/stores/lookbook.ts) and memory. */
export interface LookbookCountStore {
  /** +1, atomically. */
  bump(place: string, look: string, kind: LookbookEventKind, now?: Date): Promise<void>;
  /** Every row, optionally for one place. */
  list(place?: string): Promise<LookbookCountRow[]>;
  /** When counting started (the earliest row), null = nothing yet. */
  since(): Promise<string | null>;
}

/** At most this many rows in memory (dev / tests only). */
const MAX_ROWS = 20_000;

export function createMemoryLookbookCounts(): LookbookCountStore {
  const rows = new Map<string, LookbookCountRow & { first: string }>();
  return {
    async bump(place, look, kind, now = new Date()) {
      const id = `${place}|${look}|${kind}`;
      const r = rows.get(id);
      if (r) r.count++;
      else if (rows.size < MAX_ROWS) rows.set(id, { place, look, kind, count: 1, first: now.toISOString() });
    },
    async list(place) {
      return [...rows.values()].filter((r) => !place || r.place === place).map((r) => ({ place: r.place, look: r.look, kind: r.kind, count: r.count }));
    },
    async since() {
      let min: string | null = null;
      for (const r of rows.values()) if (!min || r.first < min) min = r.first;
      return min;
    },
  };
}

/** The database store on the own backend; memory in development; null in production without one (counts dropped). */
export function resolveLookbookCounts(env: Env = process.env): LookbookCountStore | null {
  const db = dbStores(env);
  if (db) return db.lookbookCounts;
  return mockDataAllowed(env) ? devSingleton("lookbook_counts", createMemoryLookbookCounts) : null;
}

/** Records one event. Never throws: a failed count must never affect shopping. */
export async function recordLookbookEvent(e: LookbookEvent, store: LookbookCountStore | null = resolveLookbookCounts()): Promise<void> {
  if (!store || !isPlace(e.layout) || !LOOK_KEY_RE.test(e.look)) return;
  try {
    await store.bump(e.layout, e.look, e.kind);
  } catch {
    // counting is best-effort
  }
}

const empty = (): LookbookCounts => ({ view: 0, piece: 0, add: 0, share: 0, save: 0, order: 0 });

/** Rows → one line per look (by key) with adds per 100 views; grouped by place. */
export function summarise(rows: readonly LookbookCountRow[]): Record<string, LookbookStatsRow[]> {
  const by = new Map<string, Map<string, LookbookCounts>>();
  for (const r of rows) {
    if (!(LOOKBOOK_EVENT_KINDS as readonly string[]).includes(r.kind)) continue;
    const place = by.get(r.place) ?? new Map<string, LookbookCounts>();
    by.set(r.place, place);
    const c = place.get(r.look) ?? empty();
    c[r.kind] += r.count;
    place.set(r.look, c);
  }
  const out: Record<string, LookbookStatsRow[]> = {};
  for (const [place, looks] of by) out[place] = [...looks].map(([key, c]) => ({ key, ...c, addRate: c.view ? Math.round((c.add / c.view) * 1000) / 10 : 0 }));
  return out;
}

/** Admin view: counts per place (`store`, `drop`, `lb-<slug>`) and since when. */
export async function lookbookStats(store: LookbookCountStore | null = resolveLookbookCounts()): Promise<{ since: string | null; places: Record<string, LookbookStatsRow[]> }> {
  if (!store) return { since: null, places: {} };
  try {
    const [rows, since] = await Promise.all([store.list(), store.since()]);
    return { since, places: summarise(rows) };
  } catch {
    return { since: null, places: {} };
  }
}
