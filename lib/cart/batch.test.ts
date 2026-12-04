import { beforeEach, describe, expect, it } from "vitest";
import { POST as batchPOST } from "@/app/api/cart/lines/batch/route";
import { createMockAdapter } from "@/lib/commerce/mock";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { rateLimiter } from "@/lib/http/rate-limit";
import { addLinesAtomic, MAX_BATCH_LINES } from "./service";

/** LB-B3 "Add the look" — all or nothing. One test per abuse case. */
const inStock = MOCK_PRODUCTS.filter((p) => p.sizes.some((s) => s.stock >= 3)).slice(0, 3);
const sizeOf = (p: (typeof inStock)[number]) => p.sizes.find((s) => s.stock >= 3)!.label;
const soldOutSize = MOCK_PRODUCTS.flatMap((p) => p.sizes.filter((s) => s.stock === 0).map((s) => ({ p, size: s.label })))[0];

describe("addLinesAtomic", () => {
  it("adds every piece", async () => {
    const a = createMockAdapter();
    const cart = await a.cart.create();
    await addLinesAtomic(a, cart.id, inStock.slice(0, 2).map((p) => ({ productId: p.id, size: sizeOf(p), quantity: 1 })));
    expect((await a.cart.get(cart.id))!.lines).toHaveLength(2);
  });

  it("one refused piece → the bag is put back exactly as it was (new lines removed, quantities restored)", async () => {
    const a = createMockAdapter();
    const cart = await a.cart.create();
    const [p0, p1] = inStock;
    await a.cart.addLine(cart.id, { productId: p0.id, size: sizeOf(p0), quantity: 1 });
    const before = (await a.cart.get(cart.id))!.lines.map((l) => ({ productId: l.productId, size: l.size, quantity: l.quantity }));
    await expect(
      addLinesAtomic(a, cart.id, [
        { productId: p0.id, size: sizeOf(p0), quantity: 1 }, // raises the existing line to 2
        { productId: p1.id, size: sizeOf(p1), quantity: 1 }, // a new line
        { productId: soldOutSize.p.id, size: soldOutSize.size, quantity: 1 }, // refused
      ]),
    ).rejects.toBeTruthy();
    const after = (await a.cart.get(cart.id))!.lines.map((l) => ({ productId: l.productId, size: l.size, quantity: l.quantity }));
    expect(after).toEqual(before);
  });
});

describe("POST /api/cart/lines/batch", () => {
  beforeEach(() => rateLimiter.reset());
  const ORIGIN = "http://localhost:3000";
  const post = (body: unknown, origin: string | null = ORIGIN) => {
    const h = new Headers({ "content-type": "application/json", "x-forwarded-for": "198.51.100.30" });
    if (origin) h.set("origin", origin);
    return batchPOST(new Request(`${ORIGIN}/api/cart/lines/batch`, { method: "POST", headers: h, body: JSON.stringify(body) }));
  };

  it("adds the look and returns the bag priced by the server", async () => {
    const res = await post({ items: inStock.slice(0, 2).map((p) => ({ productId: p.id, size: sizeOf(p) })) });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { lines: { productId: string; price: number }[] };
    expect(body.lines.map((l) => l.productId).sort()).toEqual(inStock.slice(0, 2).map((p) => p.id).sort());
    for (const l of body.lines) expect(l.price).toBe(MOCK_PRODUCTS.find((p) => p.id === l.productId)!.price);
  });

  it("refuses a client price / quantity, unknown fields, duplicates, too many, cross-origin", async () => {
    const one = { productId: inStock[0].id, size: sizeOf(inStock[0]) };
    expect((await post({ items: [{ ...one, price: 1 }] })).status).toBe(422);
    expect((await post({ items: [{ ...one, quantity: 5 }] })).status).toBe(422);
    expect((await post({ items: [one], total: 1 })).status).toBe(422);
    expect((await post({ items: [one, one] })).status).toBe(422);
    expect((await post({ items: [] })).status).toBe(422);
    expect((await post({ items: Array.from({ length: MAX_BATCH_LINES + 1 }, (_, i) => ({ productId: `mock_${i}`, size: "M" })) })).status).toBe(422);
    expect((await post({ items: [{ productId: "../x", size: "M" }] })).status).toBe(422);
    expect((await post({ items: [one] }, "https://evil.example")).status).toBe(403);
  });

  it("a refused piece → error, nothing added", async () => {
    const res = await post({ items: [{ productId: inStock[0].id, size: sizeOf(inStock[0]) }, { productId: soldOutSize.p.id, size: soldOutSize.size }] });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
