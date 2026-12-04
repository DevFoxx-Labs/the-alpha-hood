import { addLinesAtomic, loadCartView, MAX_BATCH_LINES, publicCartView } from "@/lib/cart/service";
import { commerce } from "@/lib/commerce";
import { guardPublicWrite, jsonError } from "@/lib/http/guard";
import { cartIdFrom, commerceErrorResponse, privateJson, setCartCookie } from "@/lib/http/commerce-http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POST /api/cart/lines/batch `{ items: [{ productId, size }] }` — LB-B3 "Add the look": 1–4 pieces, one unit each,
 * all or nothing (if one is refused, the bag is put back and that error is returned). Same rules as adding one line:
 * same-origin, rate-limited (shares the cart-write budget), price never accepted from the client, unknown fields
 * refused, no duplicate pieces.
 */
export async function POST(request: Request) {
  const guard = await guardPublicWrite(request, { name: "cart-write", limit: 60, windowMs: 60_000, maxBytes: 1024 });
  if (!guard.ok) return guard.response;
  try {
    const input = asObject(guard.body);
    rejectUnknownFields(input, ["items"]);
    const raw = input.items;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_BATCH_LINES) return jsonError(422, "invalid_input", `Add 1–${MAX_BATCH_LINES} pieces.`);
    const items: { productId: string; size: string; quantity: number }[] = [];
    const seen = new Set<string>();
    for (const r of raw) {
      const o = asObject(r);
      rejectUnknownFields(o, ["productId", "size"]);
      if (typeof o.productId !== "string" || !/^[a-z0-9_]{1,64}$/.test(o.productId)) return jsonError(422, "invalid_input", "Unknown product.");
      if (typeof o.size !== "string" || o.size.length < 1 || o.size.length > 12) return jsonError(422, "invalid_input", "Choose a size for each piece.");
      if (seen.has(o.productId)) return jsonError(422, "invalid_input", "A piece is listed twice.");
      seen.add(o.productId);
      items.push({ productId: o.productId, size: o.size, quantity: 1 });
    }
    let cartId = cartIdFrom(request);
    if (!cartId || !(await commerce.cart.get(cartId))) cartId = (await commerce.cart.create()).id;
    await addLinesAtomic(commerce, cartId, items);
    const response = privateJson(publicCartView(await loadCartView(cartId)), { status: 201 });
    setCartCookie(response, cartId);
    return response;
  } catch (error) {
    return commerceErrorResponse(error);
  }
}
