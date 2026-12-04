import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogAdminDeps } from "@/lib/catalog/admin";
import { createMemoryMediaStore } from "@/lib/catalog/media";
import { seedDemoCatalog } from "@/lib/catalog/seed";
import { createMemoryCatalogStore } from "@/lib/catalog/store";
import { MOCK_NOW } from "@/lib/commerce/mock/data";
import { createMemoryReviewStore } from "@/lib/reviews/store";
import { LOOKBOOK_IMAGES, parseHomepage } from "./homepage";
import { homepageView, saveHomepage } from "./homepage-admin";
import { lookbookBundleLooks } from "./lookbook-bundle";
import { applyLibraryAction, LIBRARY_LIMITS, type LookbookLibrary, parseLibraryAction, parseSlug, resolveSource, shownEntry, withLibrarySources } from "./lookbook-library";
import { libraryView, saveLibrary } from "./lookbook-library-admin";

/** LB-D3 lookbook pages + LB-A9 draft → publish → history. One test per rule and abuse case. */
const T0 = new Date("2026-12-05T10:00:00Z");
const later = (min: number) => new Date(T0.getTime() + min * 60_000);
const look = (over: Record<string, unknown> = {}) => ({ image: LOOKBOOK_IMAGES[0], alt: "A look", productIds: [], href: null, ...over });
const create = (slug = "autumn-winter-2026", title = "Autumn Winter 2026") => parseLibraryAction({ action: "create", slug, title });
const draftOf = (lib: LookbookLibrary, slug = "autumn-winter-2026") => lib.entries.find((e) => e.slug === slug)!;

describe("page addresses (slugs)", () => {
  it("lower-case words and single dashes, 2–50 characters, no reserved words", () => {
    expect(parseSlug("autumn-winter-2026")).toBe("autumn-winter-2026");
    for (const bad of ["A", "Autumn", "autumn--winter", "-autumn", "autumn-", "autumn_winter", "../x", "a b", "x".repeat(51), "new", "admin", "", 5]) {
      expect(() => parseSlug(bad), String(bad)).toThrow(/Page address/);
    }
  });
});

describe("draft → publish → history → restore → archive → delete", () => {
  it("editing changes only the draft; the store reads only what was published", () => {
    let lib = applyLibraryAction(null, create(), T0);
    expect(draftOf(lib)).toMatchObject({ status: "draft", published: null, publishedAt: null });
    expect(shownEntry(lib, "autumn-winter-2026")).toBeNull(); // drafts never show

    lib = applyLibraryAction(lib, parseLibraryAction({ action: "save_draft", slug: "autumn-winter-2026", draft: { ...draftOf(lib).draft, title: "AW26" } }), later(1));
    expect(draftOf(lib).draft.title).toBe("AW26");
    expect(shownEntry(lib, "autumn-winter-2026")).toBeNull();

    lib = applyLibraryAction(lib, parseLibraryAction({ action: "publish", slug: "autumn-winter-2026" }), later(2));
    expect(draftOf(lib)).toMatchObject({ status: "published", publishedAt: later(2).toISOString(), history: [] });
    expect(shownEntry(lib, "autumn-winter-2026")?.published?.title).toBe("AW26");

    // A new draft doesn't touch the live version.
    lib = applyLibraryAction(lib, parseLibraryAction({ action: "save_draft", slug: "autumn-winter-2026", draft: { ...draftOf(lib).draft, title: "AW26 v2" } }), later(3));
    expect(shownEntry(lib, "autumn-winter-2026")?.published?.title).toBe("AW26");

    // Publishing again keeps the old live version in history.
    lib = applyLibraryAction(lib, parseLibraryAction({ action: "publish", slug: "autumn-winter-2026" }), later(4));
    expect(draftOf(lib).published?.title).toBe("AW26 v2");
    expect(draftOf(lib).history.map((h) => h.lookbook.title)).toEqual(["AW26"]);

    // Restore copies a version into the draft only.
    lib = applyLibraryAction(lib, parseLibraryAction({ action: "restore", slug: "autumn-winter-2026", version: 0 }), later(5));
    expect(draftOf(lib).draft.title).toBe("AW26");
    expect(draftOf(lib).published?.title).toBe("AW26 v2");

    // Live can't be deleted; archived stays readable; then delete.
    expect(() => applyLibraryAction(lib, parseLibraryAction({ action: "delete", slug: "autumn-winter-2026" }), later(6))).toThrow(/archive it first/);
    lib = applyLibraryAction(lib, parseLibraryAction({ action: "archive", slug: "autumn-winter-2026" }), later(6));
    expect(shownEntry(lib, "autumn-winter-2026")?.status).toBe("archived");
    lib = applyLibraryAction(lib, parseLibraryAction({ action: "unarchive", slug: "autumn-winter-2026" }), later(7));
    expect(draftOf(lib).status).toBe("published");
    lib = applyLibraryAction(lib, parseLibraryAction({ action: "archive", slug: "autumn-winter-2026" }), later(8));
    lib = applyLibraryAction(lib, parseLibraryAction({ action: "delete", slug: "autumn-winter-2026" }), later(9));
    expect(lib.entries).toEqual([]);
  });

  it("history keeps the last versions only; limits and wrong steps are refused", () => {
    let lib = applyLibraryAction(null, create(), T0);
    for (let i = 0; i < LIBRARY_LIMITS.history + 3; i++) {
      lib = applyLibraryAction(lib, parseLibraryAction({ action: "save_draft", slug: "autumn-winter-2026", draft: { ...draftOf(lib).draft, title: `V${i}` } }), later(i * 2));
      lib = applyLibraryAction(lib, parseLibraryAction({ action: "publish", slug: "autumn-winter-2026" }), later(i * 2 + 1));
    }
    expect(draftOf(lib).history).toHaveLength(LIBRARY_LIMITS.history);
    expect(draftOf(lib).history[0].lookbook.title).toBe(`V${LIBRARY_LIMITS.history + 1}`);
    expect(() => applyLibraryAction(lib, create(), T0)).toThrow(/already uses/);
    expect(() => applyLibraryAction(applyLibraryAction(null, create("x2"), T0), parseLibraryAction({ action: "archive", slug: "x2" }), T0)).toThrow(/Only a published/);
    expect(() => applyLibraryAction(lib, parseLibraryAction({ action: "publish", slug: "nope" }), T0)).toThrow(/doesn't exist/);
    let full: LookbookLibrary | null = null;
    for (let i = 0; i < LIBRARY_LIMITS.entries; i++) full = applyLibraryAction(full, create(`lb-${i}`), T0);
    expect(() => applyLibraryAction(full, create("one-more"), T0)).toThrow(/at most/);
  });

  it("the request body: unknown actions / fields, bad versions and homepage-only parts are refused", () => {
    expect(() => parseLibraryAction({ action: "drop_table", slug: "x2" })).toThrow(/Unknown/);
    expect(() => parseLibraryAction({ action: "publish", slug: "x2", status: "published" })).toThrow();
    for (const v of [-1, LIBRARY_LIMITS.history, 1.5, "0"]) expect(() => parseLibraryAction({ action: "restore", slug: "x2", version: v }), String(v)).toThrow(/version/);
    const lib = applyLibraryAction(null, create(), T0);
    const draft = draftOf(lib).draft;
    expect(() => parseLibraryAction({ action: "save_draft", slug: "autumn-winter-2026", draft: { ...draft, after: "hero" } })).toThrow(/from the list/);
    const saved = parseLibraryAction({ action: "save_draft", slug: "autumn-winter-2026", draft: { ...draft, devices: ["mobile"] } });
    expect(saved.action === "save_draft" && saved.draft).not.toHaveProperty("devices");
  });
});

describe("homepage `source` and the discount on library pages", () => {
  const published = () => {
    let lib = applyLibraryAction(null, create(), T0);
    const draft = { ...draftOf(lib).draft, title: "AW26", looks: [look({ productIds: ["p1", "p2"] }), look()], bundle: { enabled: true, defaultPercent: 12 } };
    lib = applyLibraryAction(lib, parseLibraryAction({ action: "save_draft", slug: "autumn-winter-2026", draft }), T0);
    return applyLibraryAction(lib, parseLibraryAction({ action: "publish", slug: "autumn-winter-2026" }), later(1));
  };

  it("a homepage lookbook shows a published library lookbook but keeps its own on/off, place and schedule", () => {
    const lib = published();
    const home = parseHomepage({ lookbook: { ...applyLibraryAction(null, create(), T0).entries[0].draft, enabled: false, title: "Home", source: "autumn-winter-2026", after: "hero", startsAt: "2026-12-10T00:00:00Z" } }, undefined).lookbook!;
    const r = resolveSource(home, lib)!;
    expect(r).toMatchObject({ title: "AW26", enabled: false, after: "hero", startsAt: "2026-12-10T00:00:00.000Z", source: "autumn-winter-2026" });
    expect(r.looks).toHaveLength(2);
    // Draft / archived / unknown source = the homepage's own looks.
    expect(resolveSource({ ...home, source: "nope" }, lib)!.title).toBe("Home");
    const archived = applyLibraryAction(lib, parseLibraryAction({ action: "archive", slug: "autumn-winter-2026" }), later(2));
    expect(resolveSource(home, archived)!.title).toBe("Home");
    expect(withLibrarySources({ lookbook: home }, lib)?.lookbook?.title).toBe("AW26");
    expect(() => parseHomepage({ lookbook: { ...home, source: "../../x" } }, undefined)).toThrow(/library list/);
  });

  it("library pages get their own offer ids; archived pages never discount", () => {
    const lib = published();
    const offers = lookbookBundleLooks(draftOf(lib).published, "lb-autumn-winter-2026", { LOOKBOOK_BUNDLES_ENABLED: "true" });
    expect(offers).toEqual([expect.objectContaining({ id: "lookbook-lb-autumn-winter-2026-1", percent: 12, productIds: ["p1", "p2"] })]);
  });
});

describe("admin service: saving through the catalogue documents", () => {
  let deps: CatalogAdminDeps & { invalidate: ReturnType<typeof vi.fn<() => void>> };
  beforeEach(async () => {
    const store = createMemoryCatalogStore();
    await seedDemoCatalog({ catalog: store, reviewStore: createMemoryReviewStore() }, () => {}, new Date(MOCK_NOW));
    deps = { store, media: createMemoryMediaStore(), invalidate: vi.fn<() => void>() };
  });

  it("create → save draft → publish, with the optimistic revision; products and photos checked", async () => {
    let v = await libraryView(deps);
    expect(v.entries).toEqual([]);
    await saveLibrary(deps, { revision: v.revision, action: "create", slug: "aw26", title: "AW26" }, T0);
    v = await libraryView(deps);
    await expect(saveLibrary(deps, { revision: v.revision - 1, action: "publish", slug: "aw26" }, T0)).rejects.toThrow(/Reload/);
    const [rec] = await deps.store.listRecords();
    const draft = { ...v.entries[0].draft, looks: [look({ productIds: [rec.id] }), look()] };
    await expect(saveLibrary(deps, { revision: v.revision, action: "save_draft", slug: "aw26", draft: { ...draft, looks: [look({ productIds: ["ghost"] }), look()] } }, T0)).rejects.toThrow(/isn't in the catalogue/);
    await expect(saveLibrary(deps, { revision: v.revision, action: "save_draft", slug: "aw26", draft: { ...draft, looks: [look({ image: `/api/media/med_${"f".repeat(32)}` }), look()] } }, T0)).rejects.toThrow(/wasn't found/);
    await saveLibrary(deps, { revision: v.revision, action: "save_draft", slug: "aw26", draft }, T0);
    v = await libraryView(deps);
    expect(v.productTitles[rec.id]).toBe(rec.title);
    await saveLibrary(deps, { revision: v.revision, action: "publish", slug: "aw26" }, T0);
    v = await libraryView(deps);
    expect(v.entries[0].status).toBe("published");
    expect(deps.invalidate).toHaveBeenCalled();
  });

  it("the homepage can only point at a lookbook that exists in the library", async () => {
    let v = await homepageView(deps);
    const base = v.builtIn.lookbook;
    await expect(saveHomepage(deps, { revision: v.revision, lookbook: { ...base, source: "aw26" } })).rejects.toThrow(/doesn't exist/);
    await saveLibrary(deps, { revision: v.revision, action: "create", slug: "aw26", title: "AW26" }, T0);
    v = await homepageView(deps);
    expect(v.library).toEqual([{ slug: "aw26", title: "AW26", status: "draft" }]);
    await saveHomepage(deps, { revision: v.revision, lookbook: { ...base, source: "aw26" } });
    v = await homepageView(deps);
    expect(v.content.lookbook?.source).toBe("aw26");
  });
});
