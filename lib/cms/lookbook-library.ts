import { ValidationError } from "@/lib/http/guard";
import { asObject, cleanText, rejectUnknownFields } from "@/lib/validation";
import { builtInContent, type HomepageContent, LOOKBOOK_IMAGES, parseLookbook, type StoredLookbook } from "./homepage";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "./mock-home";

/**
 * LB-D3 + LB-A9 — the lookbook library: several lookbooks, each with its own page (`/lookbook/<slug>`), a draft that
 * only the admin sees, a published version the store shows, and the last versions to go back to.
 *
 *   draft ──Publish──▶ published ──Archive──▶ archived (still readable in the archive, no discount)
 *     ▲                    │  ▲                   │
 *     └──Restore version───┘  └────Unarchive──────┘
 *
 * - Editing always changes the **draft**. The store only ever reads `published` (never `draft`).
 * - Publish copies the draft to `published`; the version it replaces goes to `history` (last {@link LIBRARY_LIMITS.history}).
 * - Restore copies a history version into the draft (publish again to make it live).
 * - Delete only for lookbooks that are not live (draft or archived) — a live page has shared links.
 * - Stored with the catalogue documents (`lookbooks`, one JSON document, same optimistic revision as the homepage).
 * - The homepage lookbook can show a published library lookbook (`source`): homepage keeps its own on/off, place,
 *   schedule and devices; the looks, text and discount come from the library.
 */
export const LIBRARY_LIMITS = { entries: 40, history: 5 } as const;
/** Lower-case words joined by single dashes, 2–50 characters (the page address). */
export const LOOKBOOK_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Addresses that would clash with other pages or read as system words. */
const RESERVED = new Set(["new", "admin", "api", "archive", "index", "edit", "draft", "preview"]);

export type LookbookStatus = "draft" | "published" | "archived";

export interface LookbookEntry {
  slug: string;
  status: LookbookStatus;
  /** What the admin edits. Never shown on the store. */
  draft: StoredLookbook;
  /** What the store shows (published or archived); null until the first publish. */
  published: StoredLookbook | null;
  /** Earlier published versions, newest first. */
  history: { savedAt: string; lookbook: StoredLookbook }[];
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface LookbookLibrary {
  entries: LookbookEntry[];
}

const nowIso = (now: Date) => now.toISOString();
const empty: LookbookLibrary = { entries: [] };

export function parseSlug(v: unknown): string {
  if (typeof v !== "string" || v.length < 2 || v.length > 50 || !LOOKBOOK_SLUG_RE.test(v) || RESERVED.has(v)) {
    throw new ValidationError("Page address: 2–50 lower-case letters, numbers and single dashes, e.g. autumn-winter-2026.");
  }
  return v;
}

/** The lookbook a library page is built from (no homepage-only parts: placement, devices). */
export function parseLibraryLookbook(raw: unknown, where = "Lookbook"): StoredLookbook {
  const lb = parseLookbook(raw, where, new Set());
  const { devices: _d, after: _a, ...rest } = lb;
  void _d;
  void _a;
  return rest;
}

/** A new draft: the built-in demo's settings with the admin's title (switched on, discount off). */
export function newDraft(title: string): StoredLookbook {
  const base = builtInContent(MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE).lookbook;
  return { ...base, enabled: true, title, blurb: "", looks: LOOKBOOK_IMAGES.slice(0, 2).map((image, i) => ({ image, alt: `Look ${i + 1}`, productIds: [], href: null, model: null })) };
}

function find(lib: LookbookLibrary, slug: string): LookbookEntry {
  const e = lib.entries.find((x) => x.slug === slug);
  if (!e) throw new ValidationError("That lookbook doesn't exist any more. Reload the list.");
  return e;
}
const replace = (lib: LookbookLibrary, entry: LookbookEntry): LookbookLibrary => ({ entries: lib.entries.map((x) => (x.slug === entry.slug ? entry : x)) });

export type LibraryAction =
  | { action: "create"; slug: string; title: string }
  | { action: "save_draft"; slug: string; draft: StoredLookbook }
  | { action: "publish"; slug: string }
  | { action: "archive"; slug: string }
  | { action: "unarchive"; slug: string }
  | { action: "restore"; slug: string; version: number }
  | { action: "delete"; slug: string };

/** The admin's request body → one validated action (unknown fields and actions refused). */
export function parseLibraryAction(body: Record<string, unknown>): LibraryAction {
  const action = body.action;
  switch (action) {
    case "create": {
      rejectUnknownFields(body, ["revision", "action", "slug", "title"]);
      return { action, slug: parseSlug(body.slug), title: cleanText(body.title, "Title", { min: 2, max: 40 }) };
    }
    case "save_draft": {
      rejectUnknownFields(body, ["revision", "action", "slug", "draft"]);
      return { action, slug: parseSlug(body.slug), draft: parseLibraryLookbook(asObject(body.draft)) };
    }
    case "restore": {
      rejectUnknownFields(body, ["revision", "action", "slug", "version"]);
      const v = body.version;
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v >= LIBRARY_LIMITS.history) throw new ValidationError("Choose a saved version to restore.");
      return { action, slug: parseSlug(body.slug), version: v };
    }
    case "publish":
    case "archive":
    case "unarchive":
    case "delete":
      rejectUnknownFields(body, ["revision", "action", "slug"]);
      return { action, slug: parseSlug(body.slug) };
    default:
      throw new ValidationError("Unknown lookbook action.");
  }
}

/** Applies one action. Pure: the caller checks photos / products and writes with the optimistic revision. */
export function applyLibraryAction(current: LookbookLibrary | null | undefined, a: LibraryAction, now: Date): LookbookLibrary {
  const lib = current ?? empty;
  const at = nowIso(now);
  switch (a.action) {
    case "create": {
      if (lib.entries.length >= LIBRARY_LIMITS.entries) throw new ValidationError(`The library holds at most ${LIBRARY_LIMITS.entries} lookbooks. Delete an old draft or archived one first.`);
      if (lib.entries.some((e) => e.slug === a.slug)) throw new ValidationError("Another lookbook already uses that page address.");
      const entry: LookbookEntry = { slug: a.slug, status: "draft", draft: newDraft(a.title), published: null, history: [], createdAt: at, updatedAt: at, publishedAt: null };
      return { entries: [entry, ...lib.entries] };
    }
    case "save_draft": {
      const e = find(lib, a.slug);
      return replace(lib, { ...e, draft: a.draft, updatedAt: at });
    }
    case "publish": {
      const e = find(lib, a.slug);
      const history = e.published ? [{ savedAt: e.publishedAt ?? e.updatedAt, lookbook: e.published }, ...e.history].slice(0, LIBRARY_LIMITS.history) : e.history;
      return replace(lib, { ...e, status: "published", published: e.draft, history, publishedAt: at, updatedAt: at });
    }
    case "archive": {
      const e = find(lib, a.slug);
      if (!e.published) throw new ValidationError("Only a published lookbook can be archived.");
      return replace(lib, { ...e, status: "archived", updatedAt: at });
    }
    case "unarchive": {
      const e = find(lib, a.slug);
      if (e.status !== "archived" || !e.published) throw new ValidationError("That lookbook isn't archived.");
      return replace(lib, { ...e, status: "published", updatedAt: at });
    }
    case "restore": {
      const e = find(lib, a.slug);
      const v = e.history[a.version];
      if (!v) throw new ValidationError("That version isn't saved any more.");
      return replace(lib, { ...e, draft: v.lookbook, updatedAt: at });
    }
    case "delete": {
      const e = find(lib, a.slug);
      if (e.status === "published") throw new ValidationError("A live lookbook can't be deleted — archive it first.");
      return { entries: lib.entries.filter((x) => x.slug !== a.slug) };
    }
  }
}

/** Every lookbook version the library keeps — draft, published, history — for photo / product checks before saving. */
export const libraryLookbooks = (lib: LookbookLibrary | null | undefined): StoredLookbook[] =>
  (lib?.entries ?? []).flatMap((e) => [e.draft, ...(e.published ? [e.published] : []), ...e.history.map((h) => h.lookbook)]);

/** A library lookbook the store may show (published or archived); null for drafts and unknown slugs. */
export function shownEntry(lib: LookbookLibrary | null | undefined, slug: string): LookbookEntry | null {
  const e = lib?.entries.find((x) => x.slug === slug);
  return e && e.published && (e.status === "published" || e.status === "archived") ? e : null;
}

/**
 * The homepage lookbook with its `source` resolved: a published library lookbook's looks, text, theme and discount;
 * the homepage keeps its own on/off, place, devices and schedule. No source, or not published = unchanged.
 */
export function resolveSource(home: StoredLookbook | undefined, lib: LookbookLibrary | null | undefined): StoredLookbook | undefined {
  if (!home?.source) return home;
  const e = shownEntry(lib, home.source);
  if (!e || e.status !== "published" || !e.published) return home;
  return { ...e.published, enabled: home.enabled, source: home.source, ...(home.after ? { after: home.after } : {}), ...(home.devices ? { devices: home.devices } : {}), ...(home.startsAt ? { startsAt: home.startsAt } : {}), ...(home.endsAt ? { endsAt: home.endsAt } : {}) };
}

/** The homepage content with both layouts' `source` lookbooks resolved. */
export function withLibrarySources(content: HomepageContent | undefined, lib: LookbookLibrary | null | undefined): HomepageContent | undefined {
  if (!content) return content;
  const store = resolveSource(content.lookbook, lib);
  const drop = resolveSource(content.drop?.lookbook, lib);
  return { ...content, ...(store ? { lookbook: store } : {}), ...(content.drop ? { drop: { ...content.drop, ...(drop ? { lookbook: drop } : {}) } } : {}) };
}
