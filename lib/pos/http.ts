import type { NextResponse } from "next/server";
import { readCookie } from "@/lib/consent/cookie";
import { jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { commerceErrorResponse } from "@/lib/http/commerce-http";
import { resolveLocations } from "@/lib/locations/store";
import { BackendUnavailableError } from "@/lib/mock-guard";
import { POS_SESSION_MAX_MS, type PosStaff } from "./auth-types";
import { type PosAuthDeps, PosAuthError } from "./auth";
import { resolvePosStore } from "./store";
import { resolveShifts } from "./shift-store";
import type { ShiftDeps } from "./shifts";
import { commerce } from "@/lib/commerce";
import { resolveStockLedger } from "@/lib/stock/ledger";
import type { SaleDeps } from "./sale";
import { resolveSales } from "./sale-store";
import { resolveLoyalty } from "@/lib/loyalty/store";
import { resolveCredit } from "@/lib/wallet/store-credit";
import { resolveGiftCards } from "@/lib/giftcards/store";
import { resolveOrders } from "@/lib/orders/store";
import { resolveCustomers } from "@/lib/customers/store";
import { resolveLedger } from "@/lib/consent/ledger";
import type { CustomerDeps } from "./customers";
import { resolveGateway } from "@/lib/payments/gateway";
import { resolveDeposits, resolvePayments } from "./records-store";
import type { UpiDeps } from "./upi";
import type { ReturnDeps } from "./returns";
import type { BorisDeps } from "./boris";
import type { InventoryDeps } from "./inventory";
import type { ReportDeps } from "./reports";
import { resolveTransfers } from "@/lib/stock/transfers";
import { codeIndexFor } from "@/lib/codes/resolve";
import { dbStores } from "@/lib/db";
import { returnDeps as onlineReturnDeps } from "@/lib/account/service";
import { resolvePosReturns } from "./return-store";
import type { DisplayDeps } from "./display";
import type { OfflineDeps } from "./offline";
import { resolveOffline } from "./offline-store";
import type { CollectDeps } from "./collect";
import { defaultDeps as checkoutDeps } from "@/lib/checkout/service";
import { resolveDisplays } from "./display-store";

/**
 * POS-M1a HTTP helpers. Two httpOnly, SameSite=Strict cookies:
 * - `ah_pos_dev`: the register's device credential (180 days; set once at enrolment);
 * - `ah_pos`: the signed-in person's session on this register (≤ 12 h; idle 15 min on the server).
 * Neither is readable by page scripts; every POS write also passes the same-origin guard.
 */
export const POS_DEVICE_COOKIE = "ah_pos_dev";
export const POS_SESSION_COOKIE = "ah_pos";
const secure = () => process.env.NODE_ENV === "production";

export const posDeps = (): PosAuthDeps => ({ store: resolvePosStore(), locations: resolveLocations() });
/** POS-M1b: auth deps + the shift store. */
export const shiftDeps = (): ShiftDeps => ({ ...posDeps(), shifts: resolveShifts(), offline: resolveOffline() });
/** POS-M1c: shift deps + sales, the catalogue and store stock. */
export const walletDeps = () => ({ loyalty: resolveLoyalty(), credit: resolveCredit(), giftCards: resolveGiftCards(), orders: resolveOrders(), returns: resolvePosReturns() });
export const saleDeps = (): SaleDeps => ({ ...shiftDeps(), sales: resolveSales(), commerce, stock: resolveStockLedger(), customers: resolveCustomers(), wallet: walletDeps() });
/** POS-M1d: sale deps + UPI QR payments and the gateway. */
export const upiDeps = (): UpiDeps => ({ ...saleDeps(), payments: resolvePayments(), gateway: resolveGateway() });
export const depositDeps = () => ({ deposits: resolveDeposits(), pos: posDeps() });
/** POS-M2a: counter customers (attach by OTP, consent ledger) + the auth deps for the guard. */
export const customerDeps = (): CustomerDeps & { pos: PosAuthDeps } => ({ customers: resolveCustomers(), ledger: resolveLedger(), pos: posDeps() });
/** POS-M3a: sale deps + returns and the gateway (UPI QR refunds). */
export const returnDeps = (): ReturnDeps => ({ ...saleDeps(), returns: resolvePosReturns(), gateway: resolveGateway() });
/** POS-M3c: online orders returned at a store (through the one online return service). */
export const borisDeps = (): BorisDeps & { pos: PosAuthDeps } => ({ online: onlineReturnDeps, customers: resolveCustomers(), stock: resolveStockLedger(), locations: resolveLocations(), shifts: resolveShifts(), pos: posDeps() });
/** POS-M4: store inventory at the register (transfers, counts, found / damaged, low stock) + the auth deps. */
export const inventoryDeps = (): InventoryDeps & { pos: PosAuthDeps } => {
  const db = dbStores();
  return {
    commerce,
    locations: resolveLocations(),
    transfers: resolveTransfers(process.env, commerce.inventory),
    ledger: resolveStockLedger(),
    index: codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce),
    sales: resolveSales(),
    pos: posDeps(),
  };
};
/** POS-M5: store reports (read-only). */
export const reportDeps = (): ReportDeps => ({ sales: resolveSales(), returns: resolvePosReturns(), shifts: resolveShifts(), deposits: resolveDeposits(), commerce, webOrders: () => resolveOrders().listRecent(10_000) });
/** POS-M7a: tablets as customer screens + what consent on them needs. */
export const displayDeps = (): DisplayDeps => ({ displays: resolveDisplays(), pos: posDeps(), customers: resolveCustomers(), ledger: resolveLedger(), loyalty: resolveLoyalty() });
/** POS-M7d: offline packs + the sale deps that record their bills. */
export const offlineDeps = (): OfflineDeps => ({ ...saleDeps(), offline: resolveOffline() });
/** POS-M7c: click & collect at the counter (the online order services). */
export const collectDeps = (): CollectDeps => ({ checkout: checkoutDeps() });
/** The tablet's own credential (customer screen only — it can't sign in, sell or look anything up). */
export const POS_DISPLAY_COOKIE = "ah_pos_disp";
export const displayCookie = (request: Request): string | null => readCookie(request.headers.get("cookie"), POS_DISPLAY_COOKIE) ?? null;
export function setDisplayCookie(res: NextResponse, credential: string) {
  res.cookies.set(POS_DISPLAY_COOKIE, credential, { httpOnly: true, secure: secure(), sameSite: "strict", path: "/", maxAge: 180 * 86_400 });
}
export function clearDisplayCookie(res: NextResponse) {
  res.cookies.set(POS_DISPLAY_COOKIE, "", { httpOnly: true, secure: secure(), sameSite: "strict", path: "/", maxAge: 0 });
}
export const deviceCookie = (request: Request): string | null => readCookie(request.headers.get("cookie"), POS_DEVICE_COOKIE) ?? null;
export const sessionCookie = (request: Request): string | null => readCookie(request.headers.get("cookie"), POS_SESSION_COOKIE) ?? null;

export function setDeviceCookie(res: NextResponse, credential: string) {
  res.cookies.set(POS_DEVICE_COOKIE, credential, { httpOnly: true, secure: secure(), sameSite: "strict", path: "/", maxAge: 180 * 86_400 });
}
export function setSessionCookie(res: NextResponse, token: string) {
  res.cookies.set(POS_SESSION_COOKIE, token, { httpOnly: true, secure: secure(), sameSite: "strict", path: "/", maxAge: Math.floor(POS_SESSION_MAX_MS / 1000) });
}
export function clearSessionCookie(res: NextResponse) {
  res.cookies.set(POS_SESSION_COOKIE, "", { httpOnly: true, secure: secure(), sameSite: "strict", path: "/", maxAge: 0 });
}
export function clearDeviceCookie(res: NextResponse) {
  res.cookies.set(POS_DEVICE_COOKIE, "", { httpOnly: true, secure: secure(), sameSite: "strict", path: "/", maxAge: 0 });
}

export function posError(error: unknown): Response {
  if (error instanceof PosAuthError) return jsonError(error.status, error.code, error.message, PRIVATE_NO_STORE);
  if (error instanceof BackendUnavailableError) return jsonError(503, "unavailable", "The point of sale isn't available right now.", PRIVATE_NO_STORE);
  return commerceErrorResponse(error);
}

/** Admin view of a POS staff member: stores and PIN state, never a hash or code. */
export const posStaffView = (s: PosStaff) => ({
  id: s.id,
  name: s.name,
  status: s.status,
  assignments: s.assignments,
  pin: s.pinHash ? (s.lockedAt ? "locked" : "set") : s.setupHash ? "waiting_for_setup" : "none",
  pinSetAt: s.pinSetAt,
  updatedAt: s.updatedAt,
});
