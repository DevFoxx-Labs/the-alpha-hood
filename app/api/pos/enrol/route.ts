import { NextResponse } from "next/server";
import { guardPublicWrite, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { enrolDevice } from "@/lib/pos/auth";
import { posDeps, posError, setDeviceCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-DEV-07 POST `{ code }` — enrol this browser as a register with the one-time pairing code from Admin → Registers.
 * Public by design (the register has no session yet) but: same-origin, 5 tries / 10 min per IP, the code is single
 * use and expires in 10 minutes. Sets the httpOnly device cookie.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-enrol", limit: 5, windowMs: 10 * 60_000, maxBytes: 256 });
  if (!g.ok) return g.response;
  try {
    const body = asObject(g.body);
    rejectUnknownFields(body, ["code"]);
    const { device, credential } = await enrolDevice(posDeps(), { code: body.code });
    const res = NextResponse.json({ ok: true, register: { name: device.name, storeCode: device.storeCode } }, { headers: PRIVATE_NO_STORE });
    setDeviceCookie(res, credential);
    return res;
  } catch (error) {
    return posError(error);
  }
}
