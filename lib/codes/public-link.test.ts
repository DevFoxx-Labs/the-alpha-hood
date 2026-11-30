import { beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { createMockAdapter } from "@/lib/commerce/mock";
import type { ProductRecord } from "@/lib/catalog/store";
import { rateLimiter } from "@/lib/http/rate-limit";
import { GET as qGET } from "@/app/q/[code]/route";
import { normaliseSize, type ProductCode } from "./format";
import { resolveProductLink } from "./public-link";
import type { CodeIndex } from "./resolve";

/** CODE-60: the short product link in a tag's QR. */
const commerce = createMockAdapter();
const product = MOCK_PRODUCTS.find((p) => p.sizes.length >= 2)!;
const size = product.sizes[1].label;
const sizeSku = `${product.sku}-${normaliseSize(size)}`;

describe("resolveProductLink", () => {
  const codes: ProductCode[] = [
    { code: product.sku, kind: "colour_sku", productId: product.id, size: null, status: "active" },
    { code: sizeSku, kind: "size_sku", productId: product.id, size, status: "active" },
    { code: "AH-HD-0009-BLK-M", kind: "size_sku", productId: "prd_unpublished", size: "M", status: "active" },
    { code: "AH-HD-0010-BLK-M", kind: "size_sku", productId: "prd_lonely", size: "M", status: "retired" },
  ];
  const index: CodeIndex = { findCode: async (c) => codes.find((x) => x.code === c) ?? null };
  const rec = (id: string, styleId: string, status: ProductRecord["status"], handle: string) => ({ id, styleId, status, handle, category: "hoodies" }) as ProductRecord;
  const records = [rec("prd_unpublished", "style_x", "draft", "x-black"), rec("prd_live_sibling", "style_x", "active", "x-olive"), rec("prd_lonely", "style_y", "archived", "y-black")];
  const catalog = { getRecord: async (id: string) => records.find((r) => r.id === id) ?? null, listRecords: async () => records };

  it("a live size SKU → 308 to the product with its size; a colour SKU → 308 without", async () => {
    expect(await resolveProductLink({ commerce, index, catalog: null }, sizeSku.toLowerCase())).toEqual({ status: 308, location: `/products/${product.handle}?size=${encodeURIComponent(size)}` });
    expect(await resolveProductLink({ commerce, index, catalog: null }, product.sku)).toEqual({ status: 308, location: `/products/${product.handle}` });
  });

  it("unpublished → the style's live colour (302); retired with no live colour → category (302); unknown → 404", async () => {
    expect(await resolveProductLink({ commerce, index, catalog }, "AH-HD-0009-BLK-M")).toEqual({ status: 302, location: "/products/x-olive" });
    expect(await resolveProductLink({ commerce, index, catalog }, "AH-HD-0010-BLK-M")).toEqual({ status: 302, location: "/men/hoodies" });
    expect(await resolveProductLink({ commerce, index, catalog: null }, "AH-HD-0010-BLK-M")).toEqual({ status: 302, location: "/search?q=AH-HD-0010-BLK-M" });
    expect(await resolveProductLink({ commerce, index, catalog }, "AH-NOPE-0000")).toEqual({ status: 404 });
  });
});

describe("GET /q/[code]", () => {
  beforeEach(() => {
    rateLimiter.reset();
  });
  const get = (code: string, ip = "203.0.113.9") => qGET(new Request(`http://localhost:3000/q/${encodeURIComponent(code)}`, { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ code }) } as never);

  it("redirects on this site only, sets no cookie, is noindex and shared-cacheable", async () => {
    const r = await get(sizeSku);
    expect(r.status).toBe(308);
    expect(new URL(r.headers.get("location")!).origin).toBe("http://localhost:3000");
    expect(new URL(r.headers.get("location")!).pathname).toBe(`/products/${product.handle}`);
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(r.headers.get("x-robots-tag")).toBe("noindex");
    expect(r.headers.get("cache-control")).toContain("s-maxage");
    expect(r.headers.get("cache-control")).toContain("max-age=0");
  });

  it("never follows a URL in the code (no open redirect); junk and unknown codes → 404 page", async () => {
    for (const bad of ["https://evil.example/x", "//evil.example", "<script>", "A".repeat(200)]) {
      const r = await get(bad);
      expect(r.status, bad.slice(0, 20)).toBe(404);
      expect(r.headers.get("location")).toBeNull();
      expect(await r.text()).not.toContain("<script>");
    }
  });

  it("is rate-limited per IP", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let last = 0;
      for (let i = 0; i < 61; i++) last = (await get(product.sku, "203.0.113.77")).status;
      expect(last).toBe(429);
      expect((await get(product.sku, "203.0.113.78")).status).toBe(308);
    } finally {
      vi.useRealTimers();
    }
  });
});
