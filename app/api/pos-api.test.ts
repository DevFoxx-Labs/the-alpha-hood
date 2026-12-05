import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAudit } from "@/lib/admin/audit";
import { totpAt } from "@/lib/admin/crypto";
import { resolveStaffStore } from "@/lib/admin/staff";
import { rateLimiter } from "@/lib/http/rate-limit";
import { createLocation, ensureDefaultWarehouse, resolveLocations } from "@/lib/locations/store";
import { emptyDraft } from "@/lib/locations/types";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { normaliseSize } from "@/lib/codes/format";
import { POST as loginPOST } from "./admin/login/route";
import { POST as setupPOST } from "./admin/setup/route";
import { POST as totpEnrol } from "./admin/totp/enrol/route";
import { POST as totpVerify } from "./admin/totp/verify/route";
import { GET as devicesGET, POST as devicesPOST } from "./admin/pos/devices/route";
import { POST as deviceActionPOST } from "./admin/pos/devices/[id]/route";
import { GET as posStaffGET, POST as posStaffPOST } from "./admin/pos/staff/route";
import { POST as posStaffActionPOST } from "./admin/pos/staff/[id]/route";
import { POST as enrolPOST } from "./pos/enrol/route";
import { GET as registerGET } from "./pos/register/route";
import { POST as pinPOST } from "./pos/pin/route";
import { DELETE as sessionDELETE, GET as sessionGET, POST as sessionPOST } from "./pos/session/route";
import { GET as lookupGET } from "./pos/lookup/route";
import { GET as shiftGET, POST as shiftPOST } from "./pos/shift/route";
import { POST as movePOST } from "./pos/shift/movement/route";
import { POST as closePOST } from "./pos/shift/close/route";
import { GET as xGET } from "./pos/shift/x/route";
import { GET as adminShiftsGET } from "./admin/pos/shifts/route";
import { POST as bagPOST } from "./pos/bag/route";
import { POST as salePOST } from "./pos/sale/route";
import { GET as adminSalesGET } from "./admin/pos/sales/route";
import { GET as shiftSalesGET } from "./pos/sales/route";
import { POST as saleActionPOST } from "./pos/sale/[id]/route";
import { POST as upiPOST } from "./pos/upi/route";
import { POST as upiActionPOST } from "./pos/upi/[id]/route";
import { GET as depositGET, POST as depositPOST } from "./pos/deposit/route";
import { GET as adminTodayGET } from "./admin/pos/today/route";
import { GET as adminDepositsGET } from "./admin/pos/deposits/route";
import { POST as adminDepositPOST } from "./admin/pos/deposits/[id]/route";
import { isDemoGateway, resolveGateway } from "@/lib/payments/gateway";
import { POST as customerPOST } from "./pos/customer/route";
import { POST as customerVerifyPOST } from "./pos/customer/verify/route";
import { resolveLedger } from "@/lib/consent/ledger";
import { resolveCustomers } from "@/lib/customers/store";
import { POST as walletPOST } from "./pos/wallet/route";
import { POST as walletCodePOST } from "./pos/wallet/code/route";
import { POST as walletVerifyPOST } from "./pos/wallet/verify/route";
import { resolveLoyalty } from "@/lib/loyalty/store";
import { resolveCredit } from "@/lib/wallet/store-credit";
import { GET as billGET } from "./pos/bill/route";
import { POST as returnPOST } from "./pos/return/route";
import { GET as adminReturnsGET } from "./admin/pos/returns/route";
import { POST as exchangePOST } from "./pos/exchange/route";
import { POST as customerBillsPOST } from "./pos/customer-bills/route";
import { POST as onlineOrderPOST } from "./pos/online-order/route";
import { POST as onlineReturnPOST } from "./pos/online-return/route";
import { GET as stockGET } from "./pos/stock/route";
import { POST as stockTransferPOST } from "./pos/stock/transfer/route";
import { POST as stockCountPOST } from "./pos/stock/count/route";
import { POST as stockScanPOST } from "./pos/stock/scan/route";
import { GET as adminPosReportsGET } from "./admin/pos/reports/route";
import { GET as adminPosGstGET } from "./admin/pos/gst/route";
import { GET as attendanceGET, POST as attendancePOST } from "./pos/attendance/route";
import { GET as adminAttendanceGET } from "./admin/pos/attendance/route";
import { GET as displayGET, POST as displayPOST } from "./pos/display/route";
import { GET as displayConsentGET, POST as displayConsentPOST } from "./pos/display/consent/route";
import { POST as screenEnrolPOST } from "./pos/screen/enrol/route";
import { GET as screenFeedGET } from "./pos/screen/feed/route";
import { POST as screenAnswerPOST } from "./pos/screen/answer/route";
import { GET as collectGET, POST as collectPOST } from "./pos/collect/route";
import { GET as offlineGET, POST as offlinePOST } from "./pos/offline/route";
import { GET as adminOfflineGET } from "./admin/pos/offline/route";
import { POST as adminOfflinePOST } from "./admin/pos/offline/[id]/route";
import { offlineNumber } from "@/lib/pos/offline-types";
import { POST as cartLinePOST } from "./cart/lines/route";
import { POST as quotePOST } from "./checkout/quote/route";
import { POST as placePOST } from "./checkout/place/route";
import { POST as demoPayPOST } from "./payments/demo/route";
import { POST as otpSendPOST } from "./otp/send/route";
import { POST as otpVerifyPOST } from "./otp/verify/route";
import nextConfig from "../../next.config";
import { bumpSettingsVersion } from "@/lib/settings/version";
import { resolveStockLedger } from "@/lib/stock/ledger";

/** POS-M1a over HTTP: admin creates registers + staff; a register enrols, a person sets a PIN, signs in, looks up. */
const ORIGIN = "http://localhost:3000";
let ip = 0;
function req(path: string, method: string, body?: unknown, { cookie, headers = {} }: { cookie?: string; headers?: Record<string, string> } = {}) {
  const h = new Headers({ "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `100.70.0.${(ip % 250) + 1}`, ...headers });
  if (cookie) h.set("cookie", cookie);
  return new Request(`${ORIGIN}${path}`, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
}
const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0];
const p = <T extends object>(v: T) => ({ params: Promise.resolve(v) }) as never;
let clock = Date.parse("2026-12-01T05:00:00Z");
const secrets = new Map<string, string>();

async function adminSignIn(email: string, password: string) {
  const { ticket, step } = await (await loginPOST(req("/api/admin/login", "POST", { email, password }))).json();
  let secret = secrets.get(email);
  if (step === "enrol") {
    secret = (await (await totpEnrol(req("/api/admin/totp/enrol", "POST", { ticket }))).json()).secret;
    secrets.set(email, secret!);
  }
  vi.setSystemTime((clock += 31_000));
  const res = await totpVerify(req("/api/admin/totp/verify", "POST", { ticket, code: totpAt(secret!, Math.floor(Date.now() / 30_000)) }));
  return cookieOf(res, "ah_admin")!;
}

let owner = "";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((clock += 60_000));
  rateLimiter.reset();
  ip++;
  vi.stubEnv("POS_ENABLED", "true");
  if ((await resolveStaffStore().count()) === 0) await setupPOST(req("/api/admin/setup", "POST", { email: "owner@pos.test", name: "Owner", password: "correct horse battery staple" }));
  owner = await adminSignIn("owner@pos.test", "correct horse battery staple");
  const locs = resolveLocations();
  await ensureDefaultWarehouse(locs);
  if (!(await locs.getByCode("PAP-01"))) {
    await createLocation(locs, { code: "PAP-01", draft: { ...emptyDraft("store"), name: "API store", status: "active", address: { line1: "Shop 8, API Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("guard: every /api/pos route checks the register session, except the sign-in steps", () => {
  it("routes other than enrol / register / pin / session call posContext", () => {
    const root = join(process.cwd(), "app", "api", "pos");
    const PUBLIC = new Set(["enrol", "register", "pin", "session"].map((x) => join(root, x, "route.ts")));
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const f = join(d, n);
        if (statSync(f).isDirectory()) walk(f);
        else if (n === "route.ts") files.push(f);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(4);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      if (PUBLIC.has(f)) expect(src, f).toMatch(/deviceFromCredential|posContext|guardPublicWrite/);
      // POS-M7a: the tablet (customer screen) has its own credential and only these three routes.
      else if (f === join(root, "screen", "enrol", "route.ts")) expect(src, f).toMatch(/enrolDisplay\(/);
      else if (f.startsWith(join(root, "screen"))) expect(src, f).toContain("displayFromCredential(");
      else expect(src, f).toContain("posContext(");
    }
  });
});

describe("POS-M1a over HTTP", () => {
  it("admin: 401 / 403; the pairing and setup codes are returned once and never listed", async () => {
    expect((await devicesGET(req("/api/admin/pos/devices", "GET"))).status).toBe(401);
    expect((await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "PAP-01", name: "Counter 1" }, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    const made = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "PAP-01", name: "Counter 1" }, { cookie: owner }))).json();
    expect(made.pairingCode).toMatch(/^\d{8}$/);
    const listed = JSON.stringify(await (await devicesGET(req("/api/admin/pos/devices", "GET", undefined, { cookie: owner }))).json());
    expect(listed).not.toContain(made.pairingCode);
    expect(listed).not.toMatch(/Hash/);
    const person = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: "Ravi", assignments: [{ storeCode: "PAP-01", role: "store_lead" }] }, { cookie: owner }))).json();
    expect(person.setupCode).toMatch(/^\d{8}$/);
    const staffList = JSON.stringify(await (await posStaffGET(req("/api/admin/pos/staff", "GET", undefined, { cookie: owner }))).json());
    expect(staffList).not.toContain(person.setupCode);
    expect(staffList).not.toMatch(/Hash|scrypt/);
    expect((await resolveAudit().list({ target: `pos-staff:${person.staff.id}` })).map((a) => a.action)).toEqual(["pos.staff_create"]);
  });

  it("register flow: enrol (cookie) → set PIN → sign in (cookie) → me → lookup → sign out; kill switch → 503", async () => {
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "PAP-01", name: "Counter 2" }, { cookie: owner }))).json();
    const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: "Meera", assignments: [{ storeCode: "PAP-01", role: "pos_cashier" }] }, { cookie: owner }))).json();
    expect((await registerGET(req("/api/pos/register", "GET"))).status).toBe(401);
    expect((await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode }, { headers: { origin: "https://evil.example" } }))).status).toBe(403);
    const enrol = await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode }));
    expect(enrol.status).toBe(200);
    const devCookie = cookieOf(enrol, "ah_pos_dev")!;
    expect(enrol.headers.getSetCookie().join(";")).toMatch(/HttpOnly/i);
    expect(enrol.headers.getSetCookie().join(";")).toMatch(/SameSite=strict/i);
    const reg = await (await registerGET(req("/api/pos/register", "GET", undefined, { cookie: devCookie }))).json();
    expect(reg.staff.map((x: { name: string }) => x.name)).toContain("Meera");
    expect(JSON.stringify(reg)).not.toMatch(/Hash|scrypt|setup/i);
    expect((await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "123456" }, { cookie: devCookie }))).status).toBe(422); // weak PIN
    expect((await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "582047" }, { cookie: devCookie }))).status).toBe(200);
    expect((await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "582047" }))).status).toBe(401); // no device
    const signed = await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "582047" }, { cookie: devCookie }));
    expect(signed.status).toBe(200);
    const both = `${devCookie}; ${cookieOf(signed, "ah_pos")}`;
    expect((await (await sessionGET(req("/api/pos/session", "GET", undefined, { cookie: both }))).json()).staff).toMatchObject({ name: "Meera", role: "pos_cashier" });
    const product = MOCK_PRODUCTS.find((x) => x.sizes.length > 0)!;
    const unit = `${product.sku}-${normaliseSize(product.sizes[0].label)}`;
    const look = await (await lookupGET(req(`/api/pos/lookup?code=${encodeURIComponent(unit)}`, "GET", undefined, { cookie: both }))).json();
    expect(look.result).toMatchObject({ kind: "unit", productId: product.id });
    expect((await lookupGET(req(`/api/pos/lookup?code=${unit}`, "GET", undefined, { cookie: devCookie }))).status).toBe(401);
    expect((await sessionDELETE(req("/api/pos/session", "DELETE", {}, { cookie: both }))).status).toBe(200);
    expect((await lookupGET(req(`/api/pos/lookup?code=${unit}`, "GET", undefined, { cookie: both }))).status).toBe(401);
    // Admin disables Meera → her next sign-in fails; revoke the register → the device cookie is dead.
    expect((await posStaffActionPOST(req(`/api/admin/pos/staff/${staff.id}/x`, "POST", { action: "disable" }, { cookie: owner }), p({ id: staff.id }))).status).toBe(200);
    expect((await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "582047" }, { cookie: devCookie }))).status).toBe(401);
    const devId = ((await (await devicesGET(req("/api/admin/pos/devices", "GET", undefined, { cookie: owner }))).json()).devices as { id: string; name: string }[]).find((d) => d.name === "Counter 2")!.id;
    expect((await deviceActionPOST(req(`/api/admin/pos/devices/${devId}`, "POST", { action: "revoke" }, { cookie: owner }), p({ id: devId }))).status).toBe(200);
    expect((await registerGET(req("/api/pos/register", "GET", undefined, { cookie: devCookie }))).status).toBe(401);
    vi.stubEnv("POS_ENABLED", "false");
    expect((await enrolPOST(req("/api/pos/enrol", "POST", { code: "12345678" }))).status).toBe(503);
  });

  it("brute force: enrol codes are throttled per IP; unknown fields refused", async () => {
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await enrolPOST(req("/api/pos/enrol", "POST", { code: String(10000000 + i) }))).status;
    expect(last).toBe(429);
    ip++;
    expect((await enrolPOST(req("/api/pos/enrol", "POST", { code: "12345678", storeCode: "X" }))).status).toBe(422);
  });
});

describe("POS-M1b shifts over HTTP", () => {
  /** Enrolled register + signed-in cashier + a lead with a PIN (and the lead's own signed-in cookie). */
  async function till(name: string) {
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "PAP-01", name }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const person = async (n: string, role: string, pin: string) => {
      const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: n, assignments: [{ storeCode: "PAP-01", role }] }, { cookie: owner }))).json();
      await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin }, { cookie: dev }));
      const signed = await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin }, { cookie: dev }));
      return { id: staff.id as string, cookie: `${dev}; ${cookieOf(signed, "ah_pos")}` };
    };
    return { dev, cashier: await person(`${name} cashier`, "pos_cashier", "482910"), lead: await person(`${name} lead`, "store_lead", "739156") };
  }
  const float = { notes: { "50000": 2, "10000": 5 }, coins: 15_000 };

  it("open → movements → X (lead only) → blind close; the cashier never sees the expected total", async () => {
    const { dev, cashier, lead } = await till("Counter S1");
    expect((await shiftGET(req("/api/pos/shift", "GET", undefined, { cookie: dev }))).status).toBe(401);
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float }, { cookie: cashier.cookie, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float, extra: 1 }, { cookie: cashier.cookie }))).status).toBe(422);
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float }, { cookie: cashier.cookie }))).status).toBe(201);
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float }, { cookie: cashier.cookie }))).status).toBe(409);
    const view = await (await shiftGET(req("/api/pos/shift", "GET", undefined, { cookie: cashier.cookie }))).json();
    expect(view.shift).toMatchObject({ status: "open", floatTotal: 165_000, stale: false });
    expect(JSON.stringify(view)).not.toMatch(/expected/i);
    expect((await movePOST(req("/api/pos/shift/movement", "POST", { type: "drop", amount: 50_000, reason: "Safe" }, { cookie: cashier.cookie }))).status).toBe(409);
    expect((await movePOST(req("/api/pos/shift/movement", "POST", { type: "drop", amount: 50_000, reason: "Safe", approver: { staffId: lead.id, pin: "739156" } }, { cookie: cashier.cookie }))).status).toBe(200);
    expect((await xGET(req("/api/pos/shift/x", "GET", undefined, { cookie: cashier.cookie }))).status).toBe(403);
    // The lead signs in on the same register (that replaces nothing for the cashier's shift — the shift is per register).
    expect((await (await xGET(req("/api/pos/shift/x", "GET", undefined, { cookie: lead.cookie }))).json()).x).toMatchObject({ expectedCash: 115_000, drops: 50_000 });
    const off = await closePOST(req("/api/pos/shift/close", "POST", { counted: { notes: { "50000": 1 }, coins: 0 } }, { cookie: cashier.cookie }));
    expect(off.status).toBe(409);
    expect((await off.json()).error.code).toBe("needs_approval");
    const closed = await (await closePOST(req("/api/pos/shift/close", "POST", { counted: { notes: { "50000": 2 }, coins: 15_000 } }, { cookie: cashier.cookie }))).json();
    expect(closed.z).toMatchObject({ expectedCash: 115_000, counted: 115_000, variance: 0 });
    expect((await (await shiftGET(req("/api/pos/shift", "GET", undefined, { cookie: cashier.cookie }))).json()).shift).toBeNull();
    // Admin Z history: reports.read; no hashes or PINs.
    expect((await adminShiftsGET(req("/api/admin/pos/shifts", "GET"))).status).toBe(401);
    const hist = await (await adminShiftsGET(req("/api/admin/pos/shifts?store=PAP-01", "GET", undefined, { cookie: owner }))).json();
    expect(hist.shifts[0]).toMatchObject({ status: "closed", variance: 0, openedBy: "Counter S1 cashier", closedBy: "Counter S1 cashier" });
    expect(hist.shifts[0].movements[0]).toMatchObject({ type: "drop", approvedBy: "Counter S1 lead" });
    expect(JSON.stringify(hist)).not.toMatch(/Hash|pin"|739156|482910/);
  });
});

describe("POS-M1c selling over HTTP", () => {
  it("bag → cash sale → same key replays; prices from the server; associate can't take payment; no bill without legal data", async () => {
    const locs = resolveLocations();
    if (!(await locs.getByCode("QHT-01"))) {
      await createLocation(locs, { code: "QHT-01", draft: { ...emptyDraft("store"), name: "Bill API store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 1, Bill Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    }
    const product = MOCK_PRODUCTS.find((x) => x.sizes.length > 0 && x.price <= x.mrp && x.price < 2_000_00)!;
    const size = product.sizes[0].label;
    await resolveStockLedger().apply(`test-http-sale-${Date.now()}`, [{ locationCode: "QHT-01", productId: product.id, size, delta: 5, reason: "receive" }], { actor: null, note: "test" });
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "QHT-01", name: "Bill till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const person = async (n: string, role: string) => {
      const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: n, assignments: [{ storeCode: "QHT-01", role }] }, { cookie: owner }))).json();
      await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
      return `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    };
    const cashier = await person("Bill cashier", "pos_cashier");
    const lines = [{ productId: product.id, size, qty: 1, unitPrice: 100 }];

    // Placeholders for the legal name → no bill.
    vi.stubEnv("LEGAL_ENTITY_NAME", "");
    bumpSettingsVersion();
    expect((await bagPOST(req("/api/pos/bag", "POST", { lines }, { cookie: cashier }))).status).toBe(409);
    vi.stubEnv("LEGAL_ENTITY_NAME", "Test Apparel Pvt Ltd");
    vi.stubEnv("LEGAL_REGISTERED_ADDRESS", "1 Test Road, Pune 411001");
    bumpSettingsVersion();

    expect((await bagPOST(req("/api/pos/bag", "POST", { lines }, { cookie: dev }))).status).toBe(401);
    expect((await bagPOST(req("/api/pos/bag", "POST", { lines }, { cookie: cashier, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    const bag = (await (await bagPOST(req("/api/pos/bag", "POST", { lines }, { cookie: cashier }))).json()).bag;
    expect(bag.lines[0].unitPrice).toBe(product.price); // the client's 100 is ignored
    const sale = { key: "http-sale-key-000000000001", lines, tenders: [{ type: "cash", tendered: 500_000 }] };
    expect((await salePOST(req("/api/pos/sale", "POST", sale, { cookie: cashier }))).status).toBe(409); // no shift yet
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float: { notes: { "50000": 1 } } }, { cookie: cashier }))).status).toBe(201);
    expect((await salePOST(req("/api/pos/sale", "POST", { ...sale, total: 1 }, { cookie: cashier }))).status).toBe(422); // unknown field
    const made = await salePOST(req("/api/pos/sale", "POST", sale, { cookie: cashier }));
    expect(made.status).toBe(201);
    const bill = (await made.json()).sale;
    expect(bill.number).toMatch(/^QH01\/\d{4}\/000001$/);
    expect(bill.lines[0].unitPrice).toBe(product.price);
    const again = await salePOST(req("/api/pos/sale", "POST", sale, { cookie: cashier }));
    expect(again.status).toBe(200);
    expect((await again.json()).sale.number).toBe(bill.number);

    expect((await adminSalesGET(req("/api/admin/pos/sales", "GET"))).status).toBe(401);
    const listed = await (await adminSalesGET(req("/api/admin/pos/sales?store=QHT-01", "GET", undefined, { cookie: owner }))).json();
    expect(listed.sales.map((x: { number: string }) => x.number)).toEqual([bill.number]);
    expect(listed.totals).toMatchObject({ bills: 1, payable: bill.totals.payable, cash: bill.totals.payable });

    const associate = await person("Bill associate", "pos_associate");
    expect((await bagPOST(req("/api/pos/bag", "POST", { lines }, { cookie: associate }))).status).toBe(200);
    expect((await salePOST(req("/api/pos/sale", "POST", { ...sale, key: "http-sale-key-000000000002" }, { cookie: associate }))).status).toBe(403);
  });
});

describe("POS-M1d over HTTP", () => {
  it("void + reprint; UPI QR only bills after the gateway; deposits by a lead, reviewed by finance; store day", async () => {
    vi.stubEnv("LEGAL_ENTITY_NAME", "Test Apparel Pvt Ltd");
    vi.stubEnv("LEGAL_REGISTERED_ADDRESS", "1 Test Road, Pune 411001");
    bumpSettingsVersion();
    const locs = resolveLocations();
    if (!(await locs.getByCode("QJV-02"))) {
      await createLocation(locs, { code: "QJV-02", draft: { ...emptyDraft("store"), name: "M1d API store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 2, Void Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    }
    const product = MOCK_PRODUCTS.find((x) => x.sizes.length > 0 && x.price <= x.mrp && x.price < 2_000_00)!;
    const size = product.sizes[0].label;
    await resolveStockLedger().apply(`test-http-m1d-${Date.now()}`, [{ locationCode: "QJV-02", productId: product.id, size, delta: 5, reason: "receive" }], { actor: null, note: "test" });
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "QJV-02", name: "M1d till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const person = async (n: string, role: string, pin: string) => {
      const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: n, assignments: [{ storeCode: "QJV-02", role }] }, { cookie: owner }))).json();
      await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin }, { cookie: dev }));
      return { id: staff.id as string, cookie: `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin }, { cookie: dev })), "ah_pos")}` };
    };
    const cashier = await person("M1d cashier", "pos_cashier", "482910");
    const lead = await person("M1d lead", "store_lead", "739156");
    const lines = [{ productId: product.id, size, qty: 1 }];
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float: { notes: { "50000": 1 } } }, { cookie: cashier.cookie }))).status).toBe(201);
    const made = await (await salePOST(req("/api/pos/sale", "POST", { key: "http-m1d-key-000000000001", lines, tenders: [{ type: "cash", tendered: 500_000 }] }, { cookie: cashier.cookie }))).json();
    expect(made.error ?? null).toBeNull();
    const bill = made.sale;

    // Reprint + void
    const listed = (await (await shiftSalesGET(req("/api/pos/sales", "GET", undefined, { cookie: cashier.cookie }))).json()).sales;
    expect(listed.map((x: { id: string }) => x.id)).toContain(bill.id);
    const re = await saleActionPOST(req(`/api/pos/sale/${bill.id}`, "POST", { action: "reprint" }, { cookie: cashier.cookie }), p({ id: bill.id }));
    expect((await re.json()).duplicate).toBe(true);
    expect((await saleActionPOST(req(`/api/pos/sale/${bill.id}`, "POST", { action: "void", reason: "Wrong item" }, { cookie: cashier.cookie }), p({ id: bill.id }))).status).toBe(409); // needs a lead
    expect((await saleActionPOST(req(`/api/pos/sale/${bill.id}`, "POST", { action: "void", reason: "Wrong item", approver: { staffId: cashier.id, pin: "482910" } }, { cookie: cashier.cookie }), p({ id: bill.id }))).status).toBe(403); // self
    const v = await saleActionPOST(req(`/api/pos/sale/${bill.id}`, "POST", { action: "void", reason: "Wrong item", approver: { staffId: lead.id, pin: "739156" } }, { cookie: cashier.cookie }), p({ id: bill.id }));
    expect((await v.json()).sale.status).toBe("voided");

    // UPI QR: the register can't claim it's paid — only the gateway check completes it.
    expect((await salePOST(req("/api/pos/sale", "POST", { key: "http-m1d-key-000000000002", lines, tenders: [{ type: "upi_qr", amount: 100, paymentId: "pay_x" }] }, { cookie: cashier.cookie }))).status).toBe(422);
    const qr = (await (await upiPOST(req("/api/pos/upi", "POST", { key: "http-m1d-key-000000000003", lines, tenders: [] }, { cookie: cashier.cookie }))).json()).payment;
    expect(qr.qr).toMatch(/^upi:/);
    const pending = await (await upiActionPOST(req(`/api/pos/upi/${qr.id}`, "POST", { action: "check" }, { cookie: cashier.cookie }), p({ id: qr.id }))).json();
    expect(pending).toMatchObject({ payment: { status: "pending" }, sale: null });
    const gw = resolveGateway();
    if (!isDemoGateway(gw)) throw new Error("demo gateway expected in tests");
    const paymentId = (await import("@/lib/pos/records-store")).resolvePayments();
    gw.simulate((await paymentId.get(qr.id))!.paymentId, "succeeded");
    const paid = await (await upiActionPOST(req(`/api/pos/upi/${qr.id}`, "POST", { action: "check" }, { cookie: cashier.cookie }), p({ id: qr.id }))).json();
    expect(paid.payment.status).toBe("completed");
    expect(paid.sale.tenders[0].type).toBe("upi_qr");
    expect(JSON.stringify(paid.payment)).not.toContain("paymentId");

    // Deposits: lead only; finance reviews (audited); store day
    expect((await depositPOST(req("/api/pos/deposit", "POST", { businessDate: "2026-12-01", depositedOn: "2026-12-01", amount: 10_000, bank: "Test Bank", slipNo: "HTTP-1" }, { cookie: cashier.cookie }))).status).toBe(403);
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const dep = await depositPOST(req("/api/pos/deposit", "POST", { businessDate: today, depositedOn: today, amount: 10_000, bank: "Test Bank", slipNo: "HTTP-1" }, { cookie: lead.cookie }));
    expect(dep.status).toBe(201);
    const deposit = (await dep.json()).deposit;
    expect((await (await depositGET(req("/api/pos/deposit", "GET", undefined, { cookie: lead.cookie }))).json()).deposits[0].id).toBe(deposit.id);
    expect((await adminDepositsGET(req("/api/admin/pos/deposits", "GET"))).status).toBe(401);
    const rev = await adminDepositPOST(req(`/api/admin/pos/deposits/${deposit.id}`, "POST", { outcome: "reconciled" }, { cookie: owner }), p({ id: deposit.id }));
    expect((await rev.json()).deposit.status).toBe("reconciled");
    expect((await resolveAudit().list({ target: `pos-deposit:${deposit.id}` })).map((a) => a.action)).toEqual(["pos.deposit_reconciled"]);
    const day = await (await adminTodayGET(req("/api/admin/pos/today?store=QJV-02", "GET", undefined, { cookie: owner }))).json();
    expect(day.kpis.bills).toBe(1); // the voided bill doesn't count
    expect(day.queue.some((q: { kind: string }) => q.kind === "void")).toBe(true);
  });
});

describe("POS-M2a counter customers over HTTP", () => {
  it("code to the customer's phone → attach token → bill with the customer; consent row source pos; no number leaks", async () => {
    vi.stubEnv("LEGAL_ENTITY_NAME", "Test Apparel Pvt Ltd");
    vi.stubEnv("LEGAL_REGISTERED_ADDRESS", "1 Test Road, Pune 411001");
    bumpSettingsVersion();
    const locs = resolveLocations();
    if (!(await locs.getByCode("QKC-03"))) {
      await createLocation(locs, { code: "QKC-03", draft: { ...emptyDraft("store"), name: "M2a API store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 3, Club Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    }
    const product = MOCK_PRODUCTS.find((x) => x.sizes.length > 0 && x.price <= x.mrp && x.price < 2_000_00)!;
    const size = product.sizes[0].label;
    await resolveStockLedger().apply(`test-http-m2a-${Date.now()}`, [{ locationCode: "QKC-03", productId: product.id, size, delta: 5, reason: "receive" }], { actor: null, note: "test" });
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "QKC-03", name: "M2a till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: "M2a cashier", assignments: [{ storeCode: "QKC-03", role: "pos_cashier" }] }, { cookie: owner }))).json();
    await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
    const cookie = `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    const phone = "9812345670";

    expect((await customerPOST(req("/api/pos/customer", "POST", { phone }, { cookie: dev }))).status).toBe(401);
    expect((await customerPOST(req("/api/pos/customer", "POST", { phone }, { cookie, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await customerPOST(req("/api/pos/customer", "POST", { phone, customerId: "x" }, { cookie }))).status).toBe(422);
    const sent = await (await customerPOST(req("/api/pos/customer", "POST", { phone }, { cookie }))).json();
    expect(sent.maskedPhone).toBe("98XXXXXX70");
    expect(sent.demoCode).toMatch(/^\d{6}$/); // demo SMS only (never on the live store)
    const v = await (await customerVerifyPOST(req("/api/pos/customer/verify", "POST", { challengeId: sent.challengeId, code: sent.demoCode, name: "Asha" }, { cookie }))).json();
    expect(v.customer).toMatchObject({ firstName: "Asha", isNew: true, maskedPhone: "98XXXXXX70" });
    expect(JSON.stringify(v)).not.toContain("12345670");
    const c = (await resolveCustomers().findByPhone("+919812345670"))!;
    expect((await resolveLedger().listByUser(c.id)).map((r) => [r.purpose, r.source, r.method])).toEqual([["terms_privacy", "pos", "counter_otp"]]);

    expect((await shiftPOST(req("/api/pos/shift", "POST", { float: { notes: { "50000": 1 } } }, { cookie }))).status).toBe(201);
    const lines = [{ productId: product.id, size, qty: 1 }];
    // A client-sent customer id is not an attach token → refused, never silently attached.
    expect((await salePOST(req("/api/pos/sale", "POST", { key: "http-m2a-key-000000000001", lines, tenders: [{ type: "cash", tendered: 500_000 }], customer: c.id }, { cookie }))).status).toBe(422);
    const made = await (await salePOST(req("/api/pos/sale", "POST", { key: "http-m2a-key-000000000002", lines, tenders: [{ type: "cash", tendered: 500_000 }], customer: v.token }, { cookie }))).json();
    expect(made.sale.customer).toEqual({ id: c.id, firstName: "Asha", maskedPhone: "98XXXXXX70" });
  });
});

describe("POS-M2b discounts over HTTP", () => {
  it("bag shows the approval need; the sale refuses without a lead PIN, accepts with one; store day lists the discount", async () => {
    vi.stubEnv("LEGAL_ENTITY_NAME", "Test Apparel Pvt Ltd");
    vi.stubEnv("LEGAL_REGISTERED_ADDRESS", "1 Test Road, Pune 411001");
    bumpSettingsVersion();
    const locs = resolveLocations();
    if (!(await locs.getByCode("QMD-04"))) {
      await createLocation(locs, { code: "QMD-04", draft: { ...emptyDraft("store"), name: "M2b API store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 4, Offer Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    }
    const product = MOCK_PRODUCTS.find((x) => x.sizes.length > 0 && x.price <= x.mrp && x.price >= 50_000 && x.price < 2_000_00)!;
    const size = product.sizes[0].label;
    await resolveStockLedger().apply(`test-http-m2b-${Date.now()}`, [{ locationCode: "QMD-04", productId: product.id, size, delta: 5, reason: "receive" }], { actor: null, note: "test" });
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "QMD-04", name: "M2b till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const person = async (n: string, role: string, pin: string) => {
      const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: n, assignments: [{ storeCode: "QMD-04", role }] }, { cookie: owner }))).json();
      await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin }, { cookie: dev }));
      return { id: staff.id as string, cookie: `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin }, { cookie: dev })), "ah_pos")}` };
    };
    const cashier = await person("M2b cashier", "pos_cashier", "482910");
    const lead = await person("M2b lead", "store_lead", "739156");
    const lines = [{ productId: product.id, size, qty: 1 }];
    const adjustments = [{ scope: "bag", kind: "percent", value: 500, reason: "regular" }];
    const bag = (await (await bagPOST(req("/api/pos/bag", "POST", { lines, adjustments }, { cookie: cashier.cookie }))).json()).bag;
    expect(bag.manual).toMatchObject({ needsApproval: true, shareBp: 500 });
    expect((await bagPOST(req("/api/pos/bag", "POST", { lines, adjustments: [{ ...adjustments[0], reason: "my friend" }] }, { cookie: cashier.cookie }))).status).toBe(422);
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float: { notes: { "50000": 1 } } }, { cookie: cashier.cookie }))).status).toBe(201);
    const base = { lines, tenders: [{ type: "cash", tendered: 1_000_000 }], adjustments };
    const no = await salePOST(req("/api/pos/sale", "POST", { ...base, key: "http-m2b-key-000000000001" }, { cookie: cashier.cookie }));
    expect(no.status).toBe(409);
    expect((await no.json()).error.code).toBe("needs_approval");
    const ok = await salePOST(req("/api/pos/sale", "POST", { ...base, key: "http-m2b-key-000000000002", approver: { staffId: lead.id, pin: "739156" } }, { cookie: cashier.cookie }));
    expect(ok.status).toBe(201);
    expect((await ok.json()).sale.manual).toMatchObject({ approverId: lead.id, approverName: "M2b lead" });
    const day = await (await adminTodayGET(req("/api/admin/pos/today?store=QMD-04", "GET", undefined, { cookie: owner }))).json();
    expect(day.queue.some((q: { kind: string; text: string }) => q.kind === "discount" && q.text.includes("M2b lead"))).toBe(true);
  });
});

describe("POS-M2c wallet over HTTP", () => {
  it("balance shown → customer's code → spend token for this bill → coins + credit taken once; no token → 409", async () => {
    vi.stubEnv("LEGAL_ENTITY_NAME", "Test Apparel Pvt Ltd");
    vi.stubEnv("LEGAL_REGISTERED_ADDRESS", "1 Test Road, Pune 411001");
    bumpSettingsVersion();
    const locs = resolveLocations();
    if (!(await locs.getByCode("QNW-05"))) {
      await createLocation(locs, { code: "QNW-05", draft: { ...emptyDraft("store"), name: "M2c API store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 5, Wallet Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    }
    const product = MOCK_PRODUCTS.find((x) => x.sizes.length > 0 && x.price <= x.mrp && x.price >= 100_000 && x.price < 2_000_00)!;
    const size = product.sizes[0].label;
    await resolveStockLedger().apply(`test-http-m2c-${Date.now()}`, [{ locationCode: "QNW-05", productId: product.id, size, delta: 5, reason: "receive" }], { actor: null, note: "test" });
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "QNW-05", name: "M2c till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: "M2c cashier", assignments: [{ storeCode: "QNW-05", role: "pos_cashier" }] }, { cookie: owner }))).json();
    await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
    const cookie = `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    // A member with coins and credit, attached at the counter by their own code.
    const sent = await (await customerPOST(req("/api/pos/customer", "POST", { phone: "9811122233" }, { cookie }))).json();
    const v = await (await customerVerifyPOST(req("/api/pos/customer/verify", "POST", { challengeId: sent.challengeId, code: sent.demoCode }, { cookie }))).json();
    const c = (await resolveCustomers().findByPhone("+919811122233"))!;
    await resolveLoyalty().join(c.id);
    await resolveLoyalty().addCoins({ customerId: c.id, coins: 300, kind: "adjustment", reference: `http-m2c-${c.id}`, availableAt: new Date(Date.now() - 86_400_000).toISOString(), expiresAt: null });
    await resolveCredit().add({ customerId: c.id, amount: 20_000, reason: "adjustment", reference: `http-m2c-credit-${c.id}` });
    const lines = [{ productId: product.id, size, qty: 1 }];
    const w = (await (await walletPOST(req("/api/pos/wallet", "POST", { customer: v.token, lines }, { cookie }))).json()).wallet;
    expect(w).toMatchObject({ member: true, coinsAvailable: 300, storeCredit: 20_000 });
    expect(JSON.stringify(w)).not.toMatch(/history|reference/);
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float: { notes: { "50000": 1 } } }, { cookie }))).status).toBe(201);
    const saleKey = "http-m2c-key-000000000001";
    const tenders = [{ type: "coins", coins: 100 }, { type: "store_credit", amount: 10_000 }, { type: "cash", tendered: 500_000 }];
    expect((await salePOST(req("/api/pos/sale", "POST", { key: saleKey, lines, tenders, customer: v.token }, { cookie }))).status).toBe(409);
    vi.setSystemTime((clock += 31_000)); // OTP resend cooldown for this phone
    const code = await (await walletCodePOST(req("/api/pos/wallet/code", "POST", { customer: v.token }, { cookie }))).json();
    expect(code.maskedPhone).toBe("98XXXXXX33");
    const { spendToken } = await (await walletVerifyPOST(req("/api/pos/wallet/verify", "POST", { customer: v.token, challengeId: code.challengeId, code: code.demoCode, key: saleKey }, { cookie }))).json();
    const made = await salePOST(req("/api/pos/sale", "POST", { key: saleKey, lines, tenders, customer: v.token, spendToken }, { cookie }));
    expect(made.status).toBe(201);
    expect((await made.json()).sale.tenders.map((t: { type: string }) => t.type).sort()).toEqual(["cash", "coins", "store_credit"]);
    expect(await resolveCredit().balance(c.id)).toBe(10_000);
    expect((await salePOST(req("/api/pos/sale", "POST", { key: saleKey, lines, tenders, customer: v.token, spendToken }, { cookie }))).status).toBe(200);
    expect(await resolveCredit().balance(c.id)).toBe(10_000);
  });
});

describe("POS-M3a returns over HTTP", () => {
  it("find the bill → return one unit → credit note; associates can't; other stores' bills are 404; admin list", async () => {
    vi.stubEnv("LEGAL_ENTITY_NAME", "Test Apparel Pvt Ltd");
    vi.stubEnv("LEGAL_REGISTERED_ADDRESS", "1 Test Road, Pune 411001");
    bumpSettingsVersion();
    const locs = resolveLocations();
    for (const code of ["QSR-06", "QUR-07"]) {
      if (!(await locs.getByCode(code))) {
        await createLocation(locs, { code, draft: { ...emptyDraft("store"), name: `M3 API store ${code}`, status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 6, Return Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
      }
    }
    const product = MOCK_PRODUCTS.find((x) => x.sizes.length > 0 && x.price <= x.mrp && x.price >= 50_000 && x.price < 1_500_00 && !["sunglasses", "accessories", "innerwear", "perfumes"].includes(x.category))!;
    const size = product.sizes[0].label;
    await resolveStockLedger().apply(`test-http-m3-${Date.now()}`, [{ locationCode: "QSR-06", productId: product.id, size, delta: 5, reason: "receive" }], { actor: null, note: "test" });
    const register = async (store: string, role: string) => {
      const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: store, name: `M3 till ${role}` }, { cookie: owner }))).json();
      const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
      const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: `M3 ${role} ${store}`, assignments: [{ storeCode: store, role }] }, { cookie: owner }))).json();
      await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
      return `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    };
    const cashier = await register("QSR-06", "pos_cashier");
    const other = await register("QUR-07", "pos_cashier");
    const associate = await register("QSR-06", "pos_associate");
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float: { notes: { "50000": 4 } } }, { cookie: cashier }))).status).toBe(201);
    const bill = (await (await salePOST(req("/api/pos/sale", "POST", { key: "http-m3-sale-0000000001", lines: [{ productId: product.id, size, qty: 2 }], tenders: [{ type: "cash", tendered: 500_000 }] }, { cookie: cashier }))).json()).sale;
    const q = `/api/pos/bill?number=${encodeURIComponent(bill.number)}`;
    expect((await billGET(req(q, "GET", undefined, { cookie: other }))).status).toBe(404);
    expect((await billGET(req(q, "GET", undefined, { cookie: associate }))).status).toBe(403);
    const found = await (await billGET(req(q, "GET", undefined, { cookie: cashier }))).json();
    expect(found.eligibility.lines[0]).toMatchObject({ left: 2 });
    const body = { saleId: bill.id, key: "http-m3-ret-00000000001", lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "size", to: "original" };
    expect((await returnPOST(req("/api/pos/return", "POST", { ...body, amount: 999999 }, { cookie: cashier }))).status).toBe(422);
    expect((await returnPOST(req("/api/pos/return", "POST", body, { cookie: cashier, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    const made = await returnPOST(req("/api/pos/return", "POST", body, { cookie: cashier }));
    expect(made.status).toBe(201);
    const ret = (await made.json()).ret;
    expect(ret.number).toMatch(/^CQS6\/\d{4}\/000001$/);
    expect(ret.totals.refunded).toBeLessThanOrEqual(bill.lines[0].net);
    expect((await returnPOST(req("/api/pos/return", "POST", body, { cookie: cashier }))).status).toBe(200);
    expect((await adminReturnsGET(req("/api/admin/pos/returns", "GET"))).status).toBe(401);
    const listed = await (await adminReturnsGET(req("/api/admin/pos/returns?store=QSR-06", "GET", undefined, { cookie: owner }))).json();
    expect(listed.returns.map((r: { number: string }) => r.number)).toEqual([ret.number]);
  });
});

describe("POS-M3b exchange + no-bill returns over HTTP", () => {
  it("size swap in one call; the customer's bills only after their code; unknown fields refused", async () => {
    vi.stubEnv("LEGAL_ENTITY_NAME", "Test Apparel Pvt Ltd");
    vi.stubEnv("LEGAL_REGISTERED_ADDRESS", "1 Test Road, Pune 411001");
    bumpSettingsVersion();
    const locs = resolveLocations();
    if (!(await locs.getByCode("QVX-08"))) {
      await createLocation(locs, { code: "QVX-08", draft: { ...emptyDraft("store"), name: "M3b API store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 8, Swap Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    }
    const product = MOCK_PRODUCTS.find((x) => x.sizes.length >= 2 && x.price <= x.mrp && x.price >= 50_000 && x.price < 1_500_00 && !["sunglasses", "accessories", "innerwear", "perfumes"].includes(x.category))!;
    const [a, b] = product.sizes.map((z) => z.label);
    await resolveStockLedger().apply(`test-http-m3b-${Date.now()}`, [a, b].map((size) => ({ locationCode: "QVX-08", productId: product.id, size, delta: 5, reason: "receive" as const })), { actor: null, note: "test" });
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "QVX-08", name: "M3b till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: "M3b cashier", assignments: [{ storeCode: "QVX-08", role: "pos_cashier" }] }, { cookie: owner }))).json();
    await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
    const cookie = `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float: { notes: { "50000": 2 } } }, { cookie }))).status).toBe(201);
    const sent = await (await customerPOST(req("/api/pos/customer", "POST", { phone: "9822233344" }, { cookie }))).json();
    const v = await (await customerVerifyPOST(req("/api/pos/customer/verify", "POST", { challengeId: sent.challengeId, code: sent.demoCode }, { cookie }))).json();
    const bill = (await (await salePOST(req("/api/pos/sale", "POST", { key: "http-m3b-sale-000000001", lines: [{ productId: product.id, size: a, qty: 1 }], tenders: [{ type: "cash", tendered: 500_000 }], customer: v.token }, { cookie }))).json()).sale;

    expect((await customerBillsPOST(req("/api/pos/customer-bills", "POST", { customer: "nope" }, { cookie }))).status).toBe(422);
    const mine = await (await customerBillsPOST(req("/api/pos/customer-bills", "POST", { customer: v.token }, { cookie }))).json();
    expect(mine.bills.map((x: { number: string }) => x.number)).toEqual([bill.number]);
    expect(JSON.stringify(mine)).not.toContain("9822233344");

    const body = { saleId: bill.id, key: "http-m3b-exchange-00001", lines: [{ line: 0, qty: 1, condition: "sellable" }], reason: "size", newLines: [{ productId: product.id, size: b, qty: 1 }] };
    expect((await exchangePOST(req("/api/pos/exchange", "POST", { ...body, refund: 1 }, { cookie }))).status).toBe(422);
    const made = await exchangePOST(req("/api/pos/exchange", "POST", body, { cookie }));
    expect(made.status).toBe(201);
    const r = await made.json();
    expect(r.ret.to).toBe("exchange");
    expect(r.sale.lines[0]).toMatchObject({ productId: product.id, size: b });
    expect(r.sale.tenders.map((t: { type: string }) => t.type)).toEqual(["exchange"]);
    expect((await exchangePOST(req("/api/pos/exchange", "POST", body, { cookie }))).status).toBe(200);
    // M7e security review: the exchange's own documents can't be replayed through the sale / return routes.
    expect(r.sale.key).toBe(`xc-${body.key}-s`);
    expect((await salePOST(req("/api/pos/sale", "POST", { key: `xc-${body.key}-s`, lines: body.newLines, tenders: [{ type: "cash", tendered: 10_000_00 }] }, { cookie }))).status).toBe(422);
    expect((await returnPOST(req("/api/pos/return", "POST", { saleId: bill.id, key: `XC-${body.key}-r`, lines: body.lines, reason: "size", to: "cash" }, { cookie }))).status).toBe(422);
    expect((await exchangePOST(req("/api/pos/exchange", "POST", { ...body, key: `xc-${body.key}` }, { cookie }))).status).toBe(422);
  });
});

describe("POS-M3c online orders at the counter over HTTP", () => {
  it("needs a register session and the customer's own code; unknown fields refused", async () => {
    const body = { orderNumber: "AH1A2B3C4D", customer: "not-a-token" };
    expect((await onlineOrderPOST(req("/api/pos/online-order", "POST", body))).status).toBe(401);
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "PAP-01", name: "M3c till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: "M3c cashier", assignments: [{ storeCode: "PAP-01", role: "pos_cashier" }] }, { cookie: owner }))).json();
    await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
    const cookie = `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    expect((await onlineOrderPOST(req("/api/pos/online-order", "POST", body, { cookie }))).status).toBe(422);
    expect((await onlineOrderPOST(req("/api/pos/online-order", "POST", { ...body, customerId: "x" }, { cookie }))).status).toBe(422);
    expect((await onlineReturnPOST(req("/api/pos/online-return", "POST", { ...body, key: "http-m3c-key-0000000001", items: [], reason: "too_small", refundTo: "store_cash" }, { cookie }))).status).toBe(422);
    expect((await onlineOrderPOST(req("/api/pos/online-order", "POST", body, { cookie, headers: { origin: "https://evil.example" } }))).status).toBe(403);
  });
});

describe("POS-M4 store inventory over HTTP", () => {
  it("store lead only; requests only for this store; unknown actions and fields refused", async () => {
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "PAP-01", name: "M4 till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const person = async (n: string, role: string) => {
      const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: n, assignments: [{ storeCode: "PAP-01", role }] }, { cookie: owner }))).json();
      await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
      return `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    };
    const cashier = await person("M4 cashier", "pos_cashier");
    const lead = await person("M4 lead", "store_lead");
    expect((await stockGET(req("/api/pos/stock", "GET", undefined, { cookie: dev }))).status).toBe(401);
    expect((await stockGET(req("/api/pos/stock", "GET", undefined, { cookie: cashier }))).status).toBe(403);
    expect((await stockScanPOST(req("/api/pos/stock/scan", "POST", { reason: "found", scanned: ["X"], note: "x", requestId: crypto.randomUUID() }, { cookie: cashier }))).status).toBe(403);
    const ok = await stockGET(req("/api/pos/stock", "GET", undefined, { cookie: lead }));
    expect(ok.status).toBe(200);
    expect(Array.isArray((await ok.json()).transfers)).toBe(true);
    expect((await stockTransferPOST(req("/api/pos/stock/transfer", "POST", { action: "steal" }, { cookie: lead }))).status).toBe(422);
    expect((await stockTransferPOST(req("/api/pos/stock/transfer", "POST", { action: "request", toCode: "WH-01" }, { cookie: lead }))).status).toBe(422);
    expect((await stockTransferPOST(req("/api/pos/stock/transfer", "POST", { action: "request", fromCode: "PAP-01", lines: [] }, { cookie: lead }))).status).toBe(422);
    expect((await stockCountPOST(req("/api/pos/stock/count", "POST", { scanned: [], preview: true }, { cookie: lead, headers: { origin: "https://evil.example" } }))).status).toBe(403);
  });
});

describe("POS-M5 store reports over HTTP", () => {
  it("reports need reports.read; GST CSV is audited and formula-safe; bad store / month refused", async () => {
    expect((await adminPosReportsGET(req("/api/admin/pos/reports?kind=sales", "GET"))).status).toBe(401);
    const sales = await adminPosReportsGET(req("/api/admin/pos/reports?kind=sales&store=QSR-06", "GET", undefined, { cookie: owner }));
    expect(sales.status).toBe(200);
    expect((await sales.json()).totals).toBeTruthy();
    for (const kind of ["cash", "exceptions", "commission"]) expect((await adminPosReportsGET(req(`/api/admin/pos/reports?kind=${kind}`, "GET", undefined, { cookie: owner }))).status).toBe(200);
    expect((await adminPosGstGET(req("/api/admin/pos/gst?store=bad&month=2026-12", "GET", undefined, { cookie: owner }))).status).toBe(422);
    const month = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
    const csv = await adminPosGstGET(req(`/api/admin/pos/gst?store=QSR-06&month=${month}&format=csv`, "GET", undefined, { cookie: owner }));
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect((await csv.text()).split(String.fromCharCode(13, 10))[0]).toContain("section");
    expect((await resolveAudit().list({ target: "store:QSR-06" })).map((a) => a.action)).toContain("report.pos_gst_csv");
  });
});

describe("POS-M6 over HTTP", () => {
  it("the register has its own CSP (no third parties, no framing) and is never cached", async () => {
    const rules = await nextConfig.headers!();
    const pos = rules.find((r) => r.source === "/pos")!;
    const csp = pos.headers.find((h) => h.key === "Content-Security-Policy")!.value;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(pos.headers.find((h) => h.key === "Cache-Control")!.value).toBe("no-store");
  });

  it("clock in / out for the signed-in person; twice is refused; admin sees hours", async () => {
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "PAP-01", name: "M6 till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: "M6 associate", assignments: [{ storeCode: "PAP-01", role: "pos_associate" }] }, { cookie: owner }))).json();
    await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
    const cookie = `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    expect((await attendancePOST(req("/api/pos/attendance", "POST", { action: "in" }, { cookie: dev }))).status).toBe(401);
    expect((await attendancePOST(req("/api/pos/attendance", "POST", { action: "in", staffId: "x" }, { cookie }))).status).toBe(422);
    expect((await attendancePOST(req("/api/pos/attendance", "POST", { action: "in" }, { cookie }))).status).toBe(200);
    expect((await attendancePOST(req("/api/pos/attendance", "POST", { action: "in" }, { cookie }))).status).toBe(409);
    expect((await (await attendanceGET(req("/api/pos/attendance", "GET", undefined, { cookie }))).json()).open).toBeTruthy();
    expect((await attendancePOST(req("/api/pos/attendance", "POST", { action: "out" }, { cookie }))).status).toBe(200);
    expect((await adminAttendanceGET(req("/api/admin/pos/attendance", "GET"))).status).toBe(401);
    const hours = await (await adminAttendanceGET(req("/api/admin/pos/attendance?store=PAP-01", "GET", undefined, { cookie: owner }))).json();
    expect(hours.staffHours.some((x: { staffId: string }) => x.staffId === staff.id)).toBe(true);
  });
});

describe("POS-M7a customer screen on a tablet over HTTP", () => {
  it("lead pairs a tablet; its cookie only reads the screen and answers consent; consent rows source pos / customer_display", async () => {
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "PAP-01", name: "M7a till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const person = async (n: string, role: string, pin: string) => {
      const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: n, assignments: [{ storeCode: "PAP-01", role }] }, { cookie: owner }))).json();
      await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin }, { cookie: dev }));
      return `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin }, { cookie: dev })), "ah_pos")}`;
    };
    const cashier = await person("M7a cashier", "pos_cashier", "482910");
    const lead = await person("M7a lead", "store_lead", "739156");

    // Pairing: a lead only; same-origin.
    expect((await displayPOST(req("/api/pos/display", "POST", { action: "pair" }, { cookie: cashier }))).status).toBe(403);
    expect((await displayPOST(req("/api/pos/display", "POST", { action: "pair" }, { cookie: lead, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    const paired = await (await displayPOST(req("/api/pos/display", "POST", { action: "pair", name: "Counter tablet" }, { cookie: lead }))).json();
    expect(paired.pairingCode).toMatch(/^\d{8}$/);
    expect(JSON.stringify(await (await displayGET(req("/api/pos/display", "GET", undefined, { cookie: cashier }))).json())).not.toContain(paired.pairingCode);
    expect((await screenEnrolPOST(req("/api/pos/screen/enrol", "POST", { code: "00000000" }))).status).toBe(422);
    const screen = cookieOf(await screenEnrolPOST(req("/api/pos/screen/enrol", "POST", { code: paired.pairingCode })), "ah_pos_disp")!;
    expect(screen).toBeTruthy();
    expect((await screenEnrolPOST(req("/api/pos/screen/enrol", "POST", { code: paired.pairingCode }))).status).toBe(422);

    // The tablet's cookie is not a register: no session routes, no selling, no lookups.
    expect((await shiftGET(req("/api/pos/shift", "GET", undefined, { cookie: screen }))).status).toBe(401);
    expect((await lookupGET(req("/api/pos/lookup?q=tee", "GET", undefined, { cookie: screen }))).status).toBe(401);
    expect((await displayPOST(req("/api/pos/display", "POST", { action: "show", state: { kind: "idle" } }, { cookie: screen }))).status).toBe(401);
    // And a register's cookies don't read a screen.
    expect((await screenFeedGET(req("/api/pos/screen/feed", "GET", undefined, { cookie: cashier }))).status).toBe(401);

    // The register shows the bag; the tablet sees it.
    expect((await displayPOST(req("/api/pos/display", "POST", { action: "show", state: { kind: "bag", lines: [{ title: "Hood Tee", size: "M", qty: 1, net: 99_900, mrp: 129_900 }], total: 99_900, savings: 30_000, customer: "Asha" } }, { cookie: cashier }))).status).toBe(200);
    expect((await displayPOST(req("/api/pos/display", "POST", { action: "show", state: { kind: "html", body: "<script>" } }, { cookie: cashier }))).status).toBe(422);
    const feed = await (await screenFeedGET(req("/api/pos/screen/feed?since=-1", "GET", undefined, { cookie: screen }))).json();
    expect(feed.state).toMatchObject({ kind: "bag", total: 99_900 });

    // Consent: a customer attached by their own code, then asked on the tablet.
    const sent = await (await customerPOST(req("/api/pos/customer", "POST", { phone: "9817788990" }, { cookie: cashier }))).json();
    const v = await (await customerVerifyPOST(req("/api/pos/customer/verify", "POST", { challengeId: sent.challengeId, code: sent.demoCode, name: "Meera" }, { cookie: cashier }))).json();
    expect((await displayConsentPOST(req("/api/pos/display/consent", "POST", { action: "ask", customer: "not-a-token" }, { cookie: cashier }))).status).toBe(422);
    const ask = await (await displayConsentPOST(req("/api/pos/display/consent", "POST", { action: "ask", customer: v.token }, { cookie: cashier }))).json();
    const f2 = await (await screenFeedGET(req("/api/pos/screen/feed", "GET", undefined, { cookie: screen }))).json();
    expect(f2.consent).toMatchObject({ id: ask.askId, firstName: "Meera" });
    expect(JSON.stringify(f2)).not.toContain("7788990");
    // Only the tablet can answer (not the register's cookies); unknown fields refused.
    expect((await screenAnswerPOST(req("/api/pos/screen/answer", "POST", { askId: ask.askId, choices: { marketing_sms: true } }, { cookie: cashier }))).status).toBe(401);
    expect((await screenAnswerPOST(req("/api/pos/screen/answer", "POST", { askId: ask.askId, choices: { marketing_sms: true }, customerId: "x" }, { cookie: screen }))).status).toBe(422);
    expect((await screenAnswerPOST(req("/api/pos/screen/answer", "POST", { askId: ask.askId, choices: { marketing_sms: true } }, { cookie: screen }))).status).toBe(200);
    expect((await (await displayConsentGET(req(`/api/pos/display/consent?id=${ask.askId}`, "GET", undefined, { cookie: cashier }))).json())).toEqual({ status: "answered" });
    const c = (await resolveCustomers().findByPhone("+919817788990"))!;
    expect((await resolveLedger().listByUser(c.id)).map((r) => [r.purpose, r.status, r.source, r.method])).toEqual([
      ["terms_privacy", "granted", "pos", "counter_otp"],
      ["marketing_sms", "granted", "pos", "customer_display"],
    ]);

    // Unpair → the tablet's cookie stops and is cleared.
    const list = await (await displayGET(req("/api/pos/display", "GET", undefined, { cookie: lead }))).json();
    expect((await displayPOST(req("/api/pos/display", "POST", { action: "unpair", id: list.screens[0].id }, { cookie: cashier }))).status).toBe(403);
    expect((await displayPOST(req("/api/pos/display", "POST", { action: "unpair", id: list.screens[0].id }, { cookie: lead }))).status).toBe(200);
    const gone = await screenFeedGET(req("/api/pos/screen/feed", "GET", undefined, { cookie: screen }));
    expect(gone.status).toBe(401);
    expect(gone.headers.getSetCookie().some((x) => x.startsWith("ah_pos_disp=;"))).toBe(true);
  });
});

describe("POS-M7c click & collect over HTTP", () => {
  it("checkout collects at a store (prepaid only) → the store's register marks it ready and hands it over with the customer's code", async () => {
    vi.stubEnv("CHECKOUT_ENABLED", "true");
    vi.stubEnv("COD_ENABLED", "true");
    vi.stubEnv("CLICK_COLLECT_ENABLED", "true");
    bumpSettingsVersion();
    const locs = resolveLocations();
    for (const [code, name] of [["QHC-01", "Pickup API store"], ["QHC-02", "Other API store"]]) {
      if (!(await locs.getByCode(code))) await createLocation(locs, { code, draft: { ...emptyDraft("store"), name, status: "active", safetyStock: 0, capabilities: { ...emptyDraft("store").capabilities, sellsInStore: true, clickAndCollect: true }, address: { line1: "Shop 4, Pickup Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    }
    // The online bag accepts sizes in stock online (known gap: store-only stock can't be bagged yet).
    const product = MOCK_PRODUCTS.find((x) => x.price <= x.mrp && x.price >= 50_000 && x.sizes.some((z) => z.stock >= 3))!;
    const size = product.sizes.find((z) => z.stock >= 3)!.label;
    await resolveStockLedger().apply(`test-http-m7c-${Date.now()}`, [{ locationCode: "QHC-01", productId: product.id, size, delta: 2, reason: "receive" }], { actor: null, note: "test" });

    // Customer: sign in, bag, quote with collectAt, place (COD refused), pay.
    const sent = await (await otpSendPOST(req("/api/otp/send", "POST", { phone: "9815566778" }))).json();
    const session = cookieOf(await otpVerifyPOST(req("/api/otp/verify", "POST", { challengeId: sent.challengeId, code: sent.demoCode })), "ah_session")!;
    const cart = cookieOf(await cartLinePOST(req("/api/cart/lines", "POST", { productId: product.id, size, quantity: 1 })), "ah_cart")!;
    const shopper = `${session}; ${cart}`;
    expect((await quotePOST(req("/api/checkout/quote", "POST", { payment: "upi", collectAt: "bad code" }, { cookie: shopper }))).status).toBe(422);
    const q = await (await quotePOST(req("/api/checkout/quote", "POST", { payment: "upi", collectAt: "QHC-01" }, { cookie: shopper }))).json();
    expect(q.collect).toMatchObject({ code: "QHC-01", available: true });
    expect(q.pricing.shipping).toBe(0);
    expect(JSON.stringify(q.pickup)).not.toMatch(/gstin|safetyStock|capabilities/i);
    expect((await placePOST(req("/api/checkout/place", "POST", { collectAt: "QHC-01", payment: "cod", expectedTotal: q.payable }, { cookie: shopper, headers: { "idempotency-key": crypto.randomUUID() } }))).status).toBe(422);
    const placed = await (await placePOST(req("/api/checkout/place", "POST", { collectAt: "QHC-01", payment: "upi", expectedTotal: q.payable }, { cookie: shopper, headers: { "idempotency-key": crypto.randomUUID() } }))).json();
    expect(placed.status).toBe("pending_payment");
    const paymentId = placed.redirectUrl.split("/").pop();
    expect((await demoPayPOST(req("/api/payments/demo", "POST", { paymentId, outcome: "succeeded" }, { cookie: shopper }))).status).toBe(200);

    // Registers: one at the pickup store, one elsewhere.
    const till = async (store: string, role: string) => {
      const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: store, name: `M7c ${store} ${role}` }, { cookie: owner }))).json();
      const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
      const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: `M7c ${store} ${role}`, assignments: [{ storeCode: store, role }] }, { cookie: owner }))).json();
      await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
      return `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    };
    const cashier = await till("QHC-01", "pos_cashier");
    const associate = await till("QHC-01", "pos_associate");
    const elsewhere = await till("QHC-02", "pos_cashier");
    const number = placed.orderNumber as string;

    expect((await collectGET(req("/api/pos/collect", "GET"))).status).toBe(401);
    const queue = await (await collectGET(req("/api/pos/collect", "GET", undefined, { cookie: cashier }))).json();
    expect(queue.orders.find((o: { number: string }) => o.number === number)).toMatchObject({ state: "to_pick", customer: { maskedPhone: "98XXXXXX78" } });
    expect(JSON.stringify(queue)).not.toContain("5566778");
    expect((await (await collectGET(req("/api/pos/collect", "GET", undefined, { cookie: elsewhere }))).json()).orders.some((o: { number: string }) => o.number === number)).toBe(false);
    expect((await collectPOST(req("/api/pos/collect", "POST", { action: "ready", number }, { cookie: elsewhere }))).status).toBe(404);
    expect((await collectPOST(req("/api/pos/collect", "POST", { action: "ready", number, extra: 1 }, { cookie: cashier }))).status).toBe(422);
    expect((await collectPOST(req("/api/pos/collect", "POST", { action: "ready", number }, { cookie: cashier, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await collectPOST(req("/api/pos/collect", "POST", { action: "ready", number }, { cookie: associate }))).status).toBe(200);
    // Handing over needs a cashier (an associate can't), and the customer's own code.
    expect((await collectPOST(req("/api/pos/collect", "POST", { action: "handover", number }, { cookie: associate }))).status).toBe(403);
    vi.setSystemTime((clock += 40_000)); // past the phone's 30 s resend cooldown (sign-in code)
    const code = await (await collectPOST(req("/api/pos/collect", "POST", { action: "handover", number }, { cookie: cashier }))).json();
    expect(code.maskedPhone).toBe("98XXXXXX78");
    const wrong = code.demoCode === "000000" ? "111111" : "000000";
    expect((await collectPOST(req("/api/pos/collect", "POST", { action: "verify", number, challengeId: code.challengeId, code: wrong }, { cookie: cashier }))).status).toBe(422);
    const ok = await collectPOST(req("/api/pos/collect", "POST", { action: "verify", number, challengeId: code.challengeId, code: code.demoCode }, { cookie: cashier }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).invoice).toMatch(/^INV\//);
    expect((await (await collectPOST(req("/api/pos/collect", "POST", { action: "find", number }, { cookie: cashier }))).json()).order.collected).toBe(true);
  });
});

describe("POS-M7d offline selling over HTTP", () => {
  it("cashier prepares a pack, sends an offline bill, closes; associates can't; the admin sees the pack", async () => {
    vi.stubEnv("POS_OFFLINE_ENABLED", "true");
    vi.stubEnv("LEGAL_ENTITY_NAME", "Test Apparel Pvt Ltd");
    vi.stubEnv("LEGAL_REGISTERED_ADDRESS", "1 Test Road, Pune 411001");
    bumpSettingsVersion();
    const locs = resolveLocations();
    if (!(await locs.getByCode("QZO-07"))) await createLocation(locs, { code: "QZO-07", draft: { ...emptyDraft("store"), name: "Offline API store", status: "active", gstin: "27ABCDE1234F1Z5", address: { line1: "Shop 9, Offline Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" } } });
    const product = MOCK_PRODUCTS.find((x) => x.sizes.length > 0 && x.price <= x.mrp && x.price >= 50_000 && x.price < 3_000_00)!;
    const size = product.sizes[0].label;
    await resolveStockLedger().apply(`test-http-m7d-${Date.now()}`, [{ locationCode: "QZO-07", productId: product.id, size, delta: 3, reason: "receive" }], { actor: null, note: "test" });
    const { pairingCode } = await (await devicesPOST(req("/api/admin/pos/devices", "POST", { storeCode: "QZO-07", name: "M7d till" }, { cookie: owner }))).json();
    const dev = cookieOf(await enrolPOST(req("/api/pos/enrol", "POST", { code: pairingCode })), "ah_pos_dev")!;
    const person = async (n: string, role: string) => {
      const { staff, setupCode } = await (await posStaffPOST(req("/api/admin/pos/staff", "POST", { name: n, assignments: [{ storeCode: "QZO-07", role }] }, { cookie: owner }))).json();
      await pinPOST(req("/api/pos/pin", "POST", { staffId: staff.id, setupCode, pin: "482910" }, { cookie: dev }));
      return `${dev}; ${cookieOf(await sessionPOST(req("/api/pos/session", "POST", { staffId: staff.id, pin: "482910" }, { cookie: dev })), "ah_pos")}`;
    };
    const cashier = await person("M7d cashier", "pos_cashier");
    const associate = await person("M7d associate", "pos_associate");
    expect((await offlinePOST(req("/api/pos/offline", "POST", { action: "prepare" }, { cookie: associate }))).status).toBe(403);
    expect((await offlinePOST(req("/api/pos/offline", "POST", { action: "prepare" }, { cookie: cashier, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await offlinePOST(req("/api/pos/offline", "POST", { action: "prepare" }, { cookie: cashier }))).status).toBe(409); // no shift
    expect((await shiftPOST(req("/api/pos/shift", "POST", { float: { notes: { "50000": 1 } } }, { cookie: cashier }))).status).toBe(201);
    expect((await offlinePOST(req("/api/pos/offline", "POST", { action: "prepare", prices: [] }, { cookie: cashier }))).status).toBe(422);
    const prepared = await (await offlinePOST(req("/api/pos/offline", "POST", { action: "prepare" }, { cookie: cashier }))).json();
    expect(prepared.pack, JSON.stringify(prepared)).toBeTruthy();
    const { pack } = prepared;
    expect(pack.items.some((i: { productId: string }) => i.productId === product.id)).toBe(true);
    expect((await (await offlineGET(req("/api/pos/offline", "GET", undefined, { cookie: cashier }))).json()).pack.id).toBe(pack.id);
    const item = pack.items.find((i: { productId: string; size: string }) => i.productId === product.id && i.size === size);
    const payable = Math.round(item.unitNet / 100) * 100;
    const bill = { seq: pack.from, number: offlineNumber(pack, pack.from), at: new Date(Date.parse(pack.issuedAt) + 1000).toISOString(), lines: [{ productId: product.id, size, qty: 1 }], tendered: payable };
    // A price sent by the register is not a field the server reads (unknown fields in a bill line are ignored; totals come from its own copy).
    const synced = await (await offlinePOST(req("/api/pos/offline", "POST", { action: "sync", packId: pack.id, bills: [bill], close: { lastUsed: pack.from } }, { cookie: cashier }))).json();
    expect(synced.results[0]).toMatchObject({ number: bill.number, status: "recorded" });
    expect(synced.closed).toEqual({ missing: [] });
    expect((await (await offlineGET(req("/api/pos/offline", "GET", undefined, { cookie: cashier }))).json()).pack).toBeNull();
    // Admin: reports.read sees the pack summary (no price list); closing needs pos.manage.
    expect((await adminOfflineGET(req("/api/admin/pos/offline", "GET"))).status).toBe(401);
    const list = await (await adminOfflineGET(req("/api/admin/pos/offline?store=QZO-07", "GET", undefined, { cookie: owner }))).json();
    expect(list.packs[0]).toMatchObject({ id: pack.id, status: "closed", synced: 1, missing: [] });
    expect(JSON.stringify(list)).not.toContain("unitNet");
    expect((await adminOfflinePOST(req(`/api/admin/pos/offline/${pack.id}`, "POST", { action: "close" }), { params: Promise.resolve({ id: pack.id }) } as never)).status).toBe(401);
  });
});
