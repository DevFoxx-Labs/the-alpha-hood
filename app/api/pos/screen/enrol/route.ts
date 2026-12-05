import { NextResponse } from "next/server";
import { guardPublicWrite, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { enrolDisplay } from "@/lib/pos/display";
import { displayDeps, posError, setDisplayCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-M7a POST `{ code }` — pair this tablet as a customer screen with the code shown at the register. Public by
 * design (the tablet has nothing yet) but: same-origin, 5 tries / 10 min per IP, single-use code, 10 minutes.
 * Sets the httpOnly screen cookie (it only works for `/api/pos/screen/*`).
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-screen-enrol", limit: 5, windowMs: 10 * 60_000, maxBytes: 256 });
  if (!g.ok) return g.response;
  try {
    const body = asObject(g.body);
    rejectUnknownFields(body, ["code"]);
    const { display, credential } = await enrolDisplay(displayDeps(), { code: body.code });
    const res = NextResponse.json({ ok: true, screen: { name: display.name } }, { headers: PRIVATE_NO_STORE });
    setDisplayCookie(res, credential);
    return res;
  } catch (error) {
    return posError(error);
  }
}
