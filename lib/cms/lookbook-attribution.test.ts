import { describe, expect, it, vi } from "vitest";
import { builtInContent, LOOKBOOK_IMAGES, parseLookbook } from "./homepage";
import { createMemoryLookbookCounts } from "./lookbook-stats";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "./mock-home";

/** LB-D4 order attribution: an order that holds every piece of a look counts once for that look. */
const store = vi.hoisted(() => ({ docs: null as unknown }));
const counts = createMemoryLookbookCounts();
vi.mock("./stored", () => ({ storedCatalogDocs: async () => store.docs }));
vi.mock("./lookbook-stats", async (orig) => {
  const real = await orig<typeof import("./lookbook-stats")>();
  return { ...real, resolveLookbookCounts: () => counts };
});

const base = builtInContent(MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE);
const look = (productIds: string[], key: string) => ({ image: LOOKBOOK_IMAGES[0], alt: "A look", productIds, href: null, key });

describe("countLookbookOrder", () => {
  it("counts complete looks only (homepage + published library pages), with their stable keys; no customer data", async () => {
    const { countLookbookOrder } = await import("./lookbook-bundle-live");
    const home = parseLookbook({ ...base.lookbook, enabled: true, looks: [look(["p1", "p2"], "homelook01"), look(["p3", "p4"], "homelook02")] });
    const page = parseLookbook({ ...base.lookbook, enabled: true, looks: [look(["p1", "p2"], "pagelook01"), look(["p9"], "pagelook02")] });
    const draftOnly = parseLookbook({ ...base.lookbook, enabled: true, looks: [look(["p1", "p2"], "draftlook1"), look(["p5"], "draftlook2")] });
    store.docs = {
      homepage: { lookbook: home },
      lookbooks: {
        entries: [
          { slug: "aw26", status: "published", draft: page, published: page, history: [], createdAt: "", updatedAt: "", publishedAt: "" },
          { slug: "wip", status: "draft", draft: draftOnly, published: null, history: [], createdAt: "", updatedAt: "", publishedAt: null },
        ],
      },
    };
    expect(await countLookbookOrder(["p1", "p2", "p3"], {})).toBe(2); // home look 1 + page look 1
    expect(await countLookbookOrder(["p1"], {})).toBe(0); // incomplete
    const rows = await counts.list();
    expect(rows.map((r) => `${r.place}|${r.look}|${r.kind}|${r.count}`).sort()).toEqual(["lb-aw26|pagelook01|order|1", "store|homelook01|order|1"]);
    // A switched-off homepage lookbook doesn't count.
    store.docs = { homepage: { lookbook: { ...home, enabled: false } } };
    expect(await countLookbookOrder(["p1", "p2"], {})).toBe(0);
  });
});
