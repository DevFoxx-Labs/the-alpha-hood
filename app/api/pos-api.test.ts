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
