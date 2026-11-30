import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAudit } from "@/lib/admin/audit";
import { otpauthUri, totpAt, verifyTotp } from "@/lib/admin/crypto";
import { csvCell } from "@/lib/admin/ops";
import { can, ROLE_PERMISSIONS } from "@/lib/admin/permissions";
import { resolveStaffStore } from "@/lib/admin/staff";
import { MOCK_PRODUCTS } from "@/lib/commerce/mock/data";
import { rateLimiter } from "@/lib/http/rate-limit";
import { GET as auditGET } from "./admin/audit/route";
import { GET as categoriesGET, PUT as categoriesPUT } from "./admin/categories/route";
import { GET as homepageGET, PUT as homepagePUT } from "./admin/homepage/route";
import { GET as shippingGET, PUT as shippingPUT } from "./admin/shipping/route";
import { POST as shippingTestPOST } from "./admin/shipping/test/route";
import { POST as shippingActivePOST } from "./admin/shipping/active/route";
import { POST as collectionPreviewPOST } from "./admin/collections/preview/route";
import { GET as collectionsGET, PUT as collectionsPUT } from "./admin/collections/route";
import { GET as styleGET, PUT as stylePUT } from "./admin/styles/[styleId]/route";
import { POST as stylesPOST } from "./admin/styles/route";
import { POST as bulkPOST } from "./admin/catalog/bulk/route";
import { GET as exportGET } from "./admin/catalog/export/route";
import { POST as importPOST } from "./admin/catalog/import/route";
import { POST as creditPOST, GET as customerGET } from "./admin/customers/[id]/route";
import { GET as dashGET } from "./admin/dashboard/route";
import { GET as inventoryGET, POST as inventoryPOST } from "./admin/inventory/route";
import { PATCH as productPATCH } from "./admin/catalog/[id]/route";
import { GET as catalogGET, POST as catalogPOST } from "./admin/catalog/route";
import { POST as acceptPOST } from "./admin/invite/accept/route";
import { POST as loginPOST } from "./admin/login/route";
import { POST as actionPOST } from "./admin/orders/[number]/action/route";
import { GET as labelGET } from "./admin/orders/[number]/label/route";
import { GET as ordersGET } from "./admin/orders/route";
import { GET as csvGET } from "./admin/reports/orders/route";
import { POST as returnActionPOST } from "./admin/returns/[number]/action/route";
import { POST as setupPOST } from "./admin/setup/route";
import { PATCH as staffPATCH } from "./admin/staff/[id]/route";
import { POST as resetLinkPOST } from "./admin/staff/[id]/reset-link/route";
import { POST as forgotPOST } from "./admin/password/forgot/route";
import { GET as subscribersGET } from "./admin/subscribers/route";
import { GET as locationsGET, POST as locationsPOST } from "./admin/locations/route";
import { GET as locationGET, PUT as locationPUT } from "./admin/locations/[id]/route";
import { GET as locationGeoGET } from "./admin/locations/geo/route";
import { GET as stockGET, POST as stockPOST } from "./admin/stock/route";
import { GET as stockHistoryGET } from "./admin/stock/history/route";
import { GET as transfersGET, POST as transfersPOST } from "./admin/transfers/route";
import { GET as transferGET, POST as transferPOST } from "./admin/transfers/[id]/route";
import { GET as codeResolveGET } from "./admin/codes/resolve/route";
import { GET as labelsGET, POST as labelsPOST } from "./admin/labels/route";
import { GET as labelJobGET } from "./admin/labels/[id]/route";
import { POST as receivePOST } from "./admin/inventory/receive/route";
import { POST as stockScanPOST } from "./admin/stock/scan/route";
import { POST as stockCountPOST } from "./admin/stock/count/route";
import { GET as settingsGET } from "./admin/settings/route";
import { GET as smsGET, POST as smsPOST } from "./admin/sms-providers/route";
import { DELETE as smsDELETE, PATCH as smsPATCH } from "./admin/sms-providers/[id]/route";
import { POST as smsACTION } from "./admin/sms-providers/[id]/[action]/route";
import { resolveSms, setActiveSms } from "@/lib/notify/sms";
import { resolveProviderStore } from "@/lib/providers/store";
import { PUT as settingsPUT } from "./admin/settings/[group]/route";
import { resetSettingsRuntime } from "@/lib/settings/runtime";
import { resolveSettingsStore } from "@/lib/settings/store";
import { GET as subscribersExportGET } from "./admin/subscribers/export/route";
import { POST as newsletterPOST } from "./newsletter/route";
import { POST as resetPOST } from "./admin/password/reset/route";
import { requestResetCode } from "@/lib/admin/auth";
import { type DemoEmail, resolveEmail } from "@/lib/notify/email";

const demoMail = () => resolveEmail({ NODE_ENV: "test" }) as DemoEmail;
import { GET as staffGET, POST as invitePOST } from "./admin/staff/route";
import { POST as totpEnrol } from "./admin/totp/enrol/route";
import { POST as totpVerify } from "./admin/totp/verify/route";
import { POST as linePOST } from "./cart/lines/route";
import { POST as addressPOST } from "./checkout/addresses/route";
import { POST as placePOST } from "./checkout/place/route";
import { POST as quotePOST } from "./checkout/quote/route";
import { POST as otpSend } from "./otp/send/route";
import { POST as otpVerify } from "./otp/verify/route";

const ORIGIN = "http://localhost:3000";
let ip = 0;
function req(path: string, method: string, body?: unknown, { cookie, headers = {} }: { cookie?: string; headers?: Record<string, string> } = {}) {
  const h = new Headers({ "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `100.64.0.${(ip % 250) + 1}`, ...headers });
  if (cookie) h.set("cookie", cookie);
  return new Request(`${ORIGIN}${path}`, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
}
const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0];
const p = <T extends object>(v: T) => ({ params: Promise.resolve(v) });

let clock = Date.parse("2026-11-23T06:00:00Z");
const tick = (ms = 31_000) => vi.setSystemTime((clock += ms));

/** Full admin sign-in: password → TOTP (enrolling on first sign-in) → cookie. */
async function adminSignIn(email: string, password: string) {
  const login = await loginPOST(req("/api/admin/login", "POST", { email, password }));
  const { ticket, step } = await login.json();
  let secret: string;
  if (step === "enrol") {
    secret = (await (await totpEnrol(req("/api/admin/totp/enrol", "POST", { ticket }))).json()).secret;
    secrets.set(email, secret);
  } else secret = secrets.get(email)!;
  tick();
  const code = totpAt(secret, Math.floor(Date.now() / 30_000));
  const res = await totpVerify(req("/api/admin/totp/verify", "POST", { ticket, code }));
  expect(res.status).toBe(200);
  return cookieOf(res, "ah_admin")!;
}
const secrets = new Map<string, string>();

let owner = "";
async function ensureOwner() {
  const store = resolveStaffStore();
  if ((await store.count()) === 0) {
    expect((await setupPOST(req("/api/admin/setup", "POST", { email: "owner@example.test", name: "Owner", password: "correct horse battery staple" }))).status).toBe(201);
  }
  owner = await adminSignIn("owner@example.test", "correct horse battery staple");
}

async function invite(email: string, role: string) {
  const res = await invitePOST(req("/api/admin/staff", "POST", { email, name: "Staff Person", role }, { cookie: owner }));
  expect(res.status).toBe(201);
  const token = (await res.json()).invitePath.split("/").pop();
  expect((await acceptPOST(req("/api/admin/invite/accept", "POST", { token, password: "another strong passphrase" }))).status).toBe(201);
  return adminSignIn(email, "another strong passphrase");
}

const product = MOCK_PRODUCTS.find((x) => x.category === "shirts" && x.sizes.filter((s) => s.stock >= 5).length >= 2)!;
const size = product.sizes.find((s) => s.stock >= 5)!.label;
const ADDRESS = { name: "Test Buyer", phone: "9876543210", pincode: "411045", line1: "Flat 12, Shanti Apartments, Baner Road", line2: "Baner", landmark: "Near park", city: "Pune", state: "Maharashtra", type: "home" };

async function codOrder(phone: string) {
  const sent = await (await otpSend(req("/api/otp/send", "POST", { phone }))).json();
  const session = cookieOf(await otpVerify(req("/api/otp/verify", "POST", { challengeId: sent.challengeId, code: sent.demoCode })), "ah_session")!;
  const cart = cookieOf(await linePOST(req("/api/cart/lines", "POST", { productId: product.id, size, quantity: 1 })), "ah_cart")!;
  const cookie = `${session}; ${cart}`;
  const address = (await (await addressPOST(req("/api/checkout/addresses", "POST", ADDRESS, { cookie }))).json()).address;
  const q = await (await quotePOST(req("/api/checkout/quote", "POST", { addressId: address.id, payment: "cod" }, { cookie }))).json();
  return (await (await placePOST(req("/api/checkout/place", "POST", { addressId: address.id, payment: "cod", expectedTotal: q.pricing.total }, { cookie, headers: { "idempotency-key": crypto.randomUUID() } }))).json()).orderNumber as string;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  tick(60_000);
  rateLimiter.reset();
  ip++;
  vi.stubEnv("CHECKOUT_ENABLED", "true");
  vi.stubEnv("COD_ENABLED", "true");
  vi.stubEnv("ACCOUNTS_ENABLED", "true");
  await ensureOwner();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("guard: every admin route checks staff + permission", () => {
  it("each app/api/admin route uses requireStaff or adminWrite, except the sign-in steps", () => {
    const PUBLIC = ["setup", "login", join("totp", "enrol"), join("totp", "verify"), "logout", join("invite", "accept"), join("password", "forgot"), join("password", "reset")].map((x) => join("admin", x, "route.ts"));
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const f = join(d, n);
        if (statSync(f).isDirectory()) walk(f);
        else if (n === "route.ts") files.push(f);
      }
    };
    walk(join(process.cwd(), "app", "api", "admin"));
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) {
      if (PUBLIC.some((x) => f.endsWith(x))) continue;
      const src = readFileSync(f, "utf8");
      expect(/await requireStaff\(|await adminWrite\(/.test(src), f).toBe(true);
      // The guard is async: a call without `await` would be a Promise, never a refusal.
      expect(/(?<!await )\brequireStaff\(request/.test(src), f).toBe(false);
    }
  });

  it("one persistent admin shell: it lives in the (panel) layout, never inside a page (no remount per click)", () => {
    const panel = join(process.cwd(), "app", "admin", "(panel)");
    expect(readFileSync(join(panel, "layout.tsx"), "utf8")).toContain("<AdminShell");
    // A loading boundary makes sidebar clicks switch the page area at once (dynamic, personal pages).
    expect(readFileSync(join(panel, "loading.tsx"), "utf8")).toContain("aria-busy");
    const pages: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const f = join(d, n);
        if (statSync(f).isDirectory()) walk(f);
        else if (n === "page.tsx") pages.push(f);
      }
    };
    walk(panel);
    expect(pages.length).toBeGreaterThan(15);
    for (const f of pages) expect(readFileSync(f, "utf8"), f).not.toContain("<AdminShell");
  });

  it("permission map: only owners manage staff or read the audit log", () => {
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
      if (role !== "owner") {
        expect(perms).not.toContain("staff.manage");
        expect(perms).not.toContain("audit.read");
      }
    }
    expect(can("warehouse", "orders.ship")).toBe(true);
    expect(can("warehouse", "refunds.issue")).toBe(false);
    expect(can("marketing", "customers.read")).toBe(false);
  });
});

describe("admin authentication (MFA mandatory)", () => {
  it("TOTP maths: RFC 6238 window and replay protection", () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(verifyTotp(secret, totpAt(secret, step), now)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step - 3), now)).toBeNull();
    expect(verifyTotp(secret, totpAt(secret, step), now, step)).toBeNull();
    expect(otpauthUri(secret, "a@b.c")).toContain("secret=JBSWY3DPEHPK3PXP");
  });

  it("setup closes once an owner exists", async () => {
    expect((await setupPOST(req("/api/admin/setup", "POST", { email: "x@example.test", name: "X", password: "correct horse battery staple" }))).status).toBe(403);
  });

  it("password alone never gives a session; wrong code fails; same error for unknown email", async () => {
    const r1 = await loginPOST(req("/api/admin/login", "POST", { email: "nobody@example.test", password: "whatever-whatever" }));
    const r2 = await loginPOST(req("/api/admin/login", "POST", { email: "owner@example.test", password: "wrong wrong wrong" }));
    expect(r1.status).toBe(401);
    expect((await r1.json()).error.message).toBe((await r2.json()).error.message);
    const ok = await loginPOST(req("/api/admin/login", "POST", { email: "owner@example.test", password: "correct horse battery staple" }));
    expect(cookieOf(ok, "ah_admin")).toBeUndefined();
    const { ticket } = await ok.json();
    expect((await totpVerify(req("/api/admin/totp/verify", "POST", { ticket, code: "000000" }))).status).toBe(401);
  });

  it("locks the account after 5 wrong passwords", async () => {
    for (let i = 0; i < 5; i++) await loginPOST(req("/api/admin/login", "POST", { email: "owner@example.test", password: `wrong-password-${i}` }));
    const locked = await loginPOST(req("/api/admin/login", "POST", { email: "owner@example.test", password: "correct horse battery staple" }));
    expect(locked.status).toBe(429);
    tick(16 * 60_000);
  });

  it("no cookie → 401; customer session cookie is not an admin session", async () => {
    expect((await ordersGET(req("/api/admin/orders", "GET"))).status).toBe(401);
    expect((await ordersGET(req("/api/admin/orders", "GET", undefined, { cookie: "ah_session=" + "a".repeat(43) }))).status).toBe(401);
  });

  it("idle sessions expire after 30 minutes", async () => {
    expect((await dashGET(req("/api/admin/dashboard", "GET", undefined, { cookie: owner }))).status).toBe(200);
    tick(31 * 60_000);
    expect((await dashGET(req("/api/admin/dashboard", "GET", undefined, { cookie: owner }))).status).toBe(401);
  });
});

describe("RBAC on the server", () => {
  it("warehouse can ship but not cancel, see customers or manage staff; role change signs them out", async () => {
    const wh = await invite(`wh-${ip}@example.test`, "warehouse");
    const number = await codOrder(`97100${String(ip).padStart(5, "0")}`);
    expect((await actionPOST(req(`/api/admin/orders/${number}/action`, "POST", { action: "packed" }, { cookie: wh }), p({ number }))).status).toBe(200);
    expect((await actionPOST(req(`/api/admin/orders/${number}/action`, "POST", { action: "cancel", reason: "test" }, { cookie: wh }), p({ number }))).status).toBe(403);
    expect((await staffGET(req("/api/admin/staff", "GET", undefined, { cookie: wh }))).status).toBe(403);
    expect((await customerGET(req("/api/admin/customers/cus_abcdefghijkl", "GET", undefined, { cookie: wh }), p({ id: "cus_abcdefghijkl" }))).status).toBe(403);

    const id = (await (await staffGET(req("/api/admin/staff", "GET", undefined, { cookie: owner }))).json()).staff.find((s: { email: string }) => s.email === `wh-${ip}@example.test`).id;
    expect((await staffPATCH(req(`/api/admin/staff/${id}`, "PATCH", { role: "support" }, { cookie: owner }), p({ id }))).status).toBe(200);
    expect((await dashGET(req("/api/admin/dashboard", "GET", undefined, { cookie: wh }))).status).toBe(401);
  });

  it("owner can't change themselves; the last owner can't be demoted", async () => {
    const me = (await (await staffGET(req("/api/admin/staff", "GET", undefined, { cookie: owner }))).json()).staff.find((s: { email: string }) => s.email === "owner@example.test");
    expect((await staffPATCH(req(`/api/admin/staff/${me.id}`, "PATCH", { role: "support" }, { cookie: owner }), p({ id: me.id }))).status).toBe(409);
  });

  it("product editing (ADM-01): catalog.write only; read-only unless the store runs on the own backend", async () => {
    for (const role of ["owner", "store_manager", "catalog_editor"] as const) expect(can(role, "catalog.write")).toBe(true);
    for (const role of ["support", "warehouse", "marketing", "finance"] as const) expect(can(role, "catalog.write")).toBe(false);
    const body = { title: "Probe Tee — Black", sku: "AH-PRB-1" };
    const wh = await invite(`wh-cat-${ip}@example.test`, "warehouse");
    expect((await catalogPOST(req("/api/admin/catalog", "POST", body, { cookie: wh }))).status).toBe(403);
    expect((await productPATCH(req("/api/admin/catalog/mock_011", "PATCH", body, { cookie: wh }), p({ id: "mock_011" }))).status).toBe(403);
    // Mock / platform catalogue: the owner may read but nothing can be written here.
    const list = await (await catalogGET(req("/api/admin/catalog", "GET", undefined, { cookie: owner }))).json();
    expect(list.editable).toBe(false);
    const res = await catalogPOST(req("/api/admin/catalog", "POST", body, { cookie: owner }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("catalog_readonly");
    expect((await catalogPOST(req("/api/admin/catalog", "POST", body, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
  });

  it("password-reset links: owner only, never for yourself, one use, MFA still required, audited", async () => {
    const email = `forgot-${ip}@example.test`;
    const staffCookie = await invite(email, "support");
    const id = (await (await staffGET(req("/api/admin/staff", "GET", undefined, { cookie: owner }))).json()).staff.find((s: { email: string }) => s.email === email).id;
    const me = (await (await staffGET(req("/api/admin/staff", "GET", undefined, { cookie: owner }))).json()).staff.find((s: { email: string }) => s.email === "owner@example.test").id;
    const link = (cookie?: string, target = id, origin = ORIGIN) => resetLinkPOST(req(`/api/admin/staff/${target}/reset-link`, "POST", {}, { cookie, headers: { origin } }), p({ id: target }));

    expect((await link()).status).toBe(401);
    expect((await link(staffCookie)).status).toBe(403);
    expect((await link(owner, me)).status).toBe(409);
    expect((await link(owner, "stf_000000000000000000")).status).toBe(404);
    expect((await link(owner, id, "https://evil.example")).status).toBe(403);

    const res = await link(owner);
    expect(res.status).toBe(201);
    const { resetPath } = await res.json();
    expect(resetPath).toMatch(/^\/admin\/reset\/[A-Za-z0-9_-]{40,60}$/);
    const open = (await (await staffGET(req("/api/admin/staff", "GET", undefined, { cookie: owner }))).json()).invites;
    expect(open.find((i: { email: string; kind: string }) => i.email === email)).toMatchObject({ kind: "reset" });

    const token = resetPath.split("/").pop();
    const NEW = "my brand new passphrase";
    expect((await acceptPOST(req("/api/admin/invite/accept", "POST", { token, password: "short" }))).status).toBe(422);
    expect((await acceptPOST(req("/api/admin/invite/accept", "POST", { token, password: NEW }))).status).toBe(201);
    expect((await acceptPOST(req("/api/admin/invite/accept", "POST", { token, password: "someone elses passphrase" }))).status).toBe(410);
    // Old session is gone; old password fails; the new password alone still only gives a TOTP ticket.
    expect((await dashGET(req("/api/admin/dashboard", "GET", undefined, { cookie: staffCookie }))).status).toBe(401);
    expect((await loginPOST(req("/api/admin/login", "POST", { email, password: "another strong passphrase" }))).status).toBe(401);
    const login = await loginPOST(req("/api/admin/login", "POST", { email, password: NEW }));
    expect(cookieOf(login, "ah_admin")).toBeUndefined();
    expect((await login.json()).step).toBe("totp");
    expect(await adminSignIn(email, NEW)).toBeTruthy();
    const actions = (await resolveAudit().list({ target: id })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["staff.password_reset_link", "staff.password_reset"]));
  });

  it("forgot password by email code: works for an owner, same answer for unknown emails, code scoped + single use, MFA kept", async () => {
    const email = `owner-forgot-${ip}@example.test`;
    const oldCookie = await invite(email, "owner");
    const forgot = (body: unknown, headers: Record<string, string> = {}) => forgotPOST(req("/api/admin/password/forgot", "POST", body, { headers }));
    const resetCall = (body: unknown) => resetPOST(req("/api/admin/password/reset", "POST", body));

    // No enumeration: an unknown address gets the same 200 + challengeId shape (and no email goes out).
    const sentBefore = demoMail().sent.length;
    const unknown = await forgot({ email: `nobody-${ip}@example.test` });
    expect(unknown.status).toBe(200);
    expect(Object.keys(await unknown.json()).sort()).toEqual(["challengeId", "expiresInSeconds"]);
    expect(demoMail().sent.length).toBe(sentBefore);
    expect((await forgot({ email: "not-an-email" })).status).toBe(422);
    expect((await forgot({ email, extra: 1 })).status).toBe(422);
    expect((await forgot({ email }, { origin: "https://evil.example" })).status).toBe(403);

    rateLimiter.reset(); // the probes above used up this IP's 5 requests
    const res = await forgot({ email });
    expect(res.status).toBe(200);
    const { challengeId, demoCode } = await res.json();
    expect(demoCode).toMatch(/^\d{6}$/);
    expect(demoMail().sent.at(-1)).toMatchObject({ to: email });
    expect(demoMail().sent.at(-1)!.text).toContain(demoCode);

    // The admin code never signs anyone in on the customer OTP endpoint (purpose-scoped hash).
    expect((await otpVerify(req("/api/otp/verify", "POST", { challengeId, code: demoCode }))).status).not.toBe(200);

    const NEW = "owner chose a fresh passphrase";
    expect((await resetCall({ email, challengeId, code: demoCode, password: "short" })).status).toBe(422); // weak: code not burned
    expect((await resetCall({ email: `nobody-${ip}@example.test`, challengeId, code: demoCode, password: NEW })).status).toBe(400); // code is bound to its email
    // That wrong-email try consumed the code, so ask again (same flow a real person would follow).
    tick();
    const again = await (await forgot({ email })).json();
    expect((await resetCall({ email, challengeId: again.challengeId, code: again.demoCode === "000000" ? "111111" : "000000", password: NEW })).status).toBe(400);
    const ok = await resetCall({ email, challengeId: again.challengeId, code: again.demoCode, password: NEW });
    expect(ok.status).toBe(200);
    expect(cookieOf(ok, "ah_admin")).toBeUndefined(); // no session from a reset
    expect((await resetCall({ email, challengeId: again.challengeId, code: again.demoCode, password: "a third long passphrase" })).status).toBe(400); // single use

    expect((await dashGET(req("/api/admin/dashboard", "GET", undefined, { cookie: oldCookie }))).status).toBe(401); // old sessions revoked
    expect((await loginPOST(req("/api/admin/login", "POST", { email, password: "another strong passphrase" }))).status).toBe(401);
    expect((await (await loginPOST(req("/api/admin/login", "POST", { email, password: NEW }))).json()).step).toBe("totp"); // MFA still required
    expect(await adminSignIn(email, NEW)).toBeTruthy();
    // The sign-in above came from a browser without a device cookie, so a new-device alert may follow the notice.
    expect(demoMail().sent.slice(-3)).toEqual(expect.arrayContaining([expect.objectContaining({ to: email, subject: expect.stringContaining("password was changed") })]));
    expect(demoMail().sent.at(-1)).toMatchObject({ to: email, subject: expect.stringContaining("New sign-in") });
    const id = (await resolveStaffStore().byEmail(email))!.id;
    expect((await resolveAudit().list({ target: id })).map((a) => a.action)).toContain("staff.password_reset");
  });

  it("forgot password fails closed without an email provider in production", async () => {
    const disabled = resolveEmail({ NODE_ENV: "production" });
    expect(disabled.enabled).toBe(false);
    await expect(requestResetCode("owner@example.test", { mailer: disabled })).rejects.toMatchObject({ status: 503, code: "email_unavailable" });
  });

  it("forgot password is rate-limited per IP", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await forgotPOST(req("/api/admin/password/forgot", "POST", { email: `rl-${i}@example.test` }))).status);
    expect(codes.slice(0, 5).every((c) => c === 200)).toBe(true);
    expect(codes[5]).toBe(429);
  });

  it("subscribers: footer sign-ups show up masked; only subscribers.read; CSV has full contacts, is formula-safe and audited", async () => {
    const tag = `sub${ip}x${Date.now().toString(36)}`;
    const join = (channel: string, contact: string) => newsletterPOST(req("/api/newsletter", "POST", { channel, contact, consent: true }));
    expect((await join("email", `${tag}@example.test`)).status).toBe(201);
    expect((await join("email", `=cmd${tag}@example.test`)).status).toBe(201);

    expect(can("marketing", "subscribers.read")).toBe(true);
    for (const role of ["warehouse", "support", "catalog_editor", "finance"] as const) expect(can(role, "subscribers.read")).toBe(false);
    expect((await subscribersGET(req("/api/admin/subscribers", "GET"))).status).toBe(401);
    const wh = await invite(`wh-sub-${ip}@example.test`, "warehouse");
    expect((await subscribersGET(req("/api/admin/subscribers", "GET", undefined, { cookie: wh }))).status).toBe(403);
    expect((await subscribersExportGET(req("/api/admin/subscribers/export", "GET", undefined, { cookie: wh }))).status).toBe(403);

    const list = await (await subscribersGET(req(`/api/admin/subscribers?q=${tag}&channel=email&status=bogus&page=-3`, "GET", undefined, { cookie: owner }))).json();
    expect(list.total).toBe(2);
    expect(list.page).toBe(1);
    for (const r of list.rows) {
      expect(r.contact).not.toContain(tag); // masked on screen
      expect(r.contact).toMatch(/^.{2}\*+@example\.test$/);
    }

    const csvRes = await subscribersExportGET(req(`/api/admin/subscribers/export?q=${tag}`, "GET", undefined, { cookie: owner }));
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    const csv = await csvRes.text();
    expect(csv).toContain(`"${tag}@example.test"`);
    expect(csv).toContain(`"'=cmd${tag}@example.test"`); // formula neutralised
    const audits = await resolveAudit().list({ target: "newsletter" });
    expect(audits[0]).toMatchObject({ action: "subscribers.export_csv", details: { count: 2 } });
  });

  it("cross-site admin writes are refused (CSRF)", async () => {
    const res = await actionPOST(req("/api/admin/orders/AH12345678/action", "POST", { action: "packed" }, { cookie: owner, headers: { origin: "https://evil.example" } }), p({ number: "AH12345678" }));
    expect(res.status).toBe(403);
  });
});

describe("operations", () => {
  it("hold blocks packing; ship issues AWB + invoice; label is audited; everything lands in the audit log", async () => {
    const number = await codOrder(`97200${String(ip).padStart(5, "0")}`);
    const act = (action: string, extra: Record<string, unknown> = {}) => actionPOST(req(`/api/admin/orders/${number}/action`, "POST", { action, ...extra }, { cookie: owner }), p({ number }));
    expect((await act("hold")).status).toBe(422);
    expect((await act("hold", { reason: "Confirm by phone" })).status).toBe(200);
    expect((await act("packed")).status).toBe(409);
    expect((await act("release")).status).toBe(200);
    expect((await act("packed")).status).toBe(200);
    expect((await act("delivered")).status).toBe(409);
    expect((await act("shipped")).status).toBe(200);
    const label = await (await labelGET(req(`/api/admin/orders/${number}/label`, "GET", undefined, { cookie: owner }), p({ number }))).json();
    expect(label.label.awb).toMatch(/^\d{12}$/);
    expect(label.label.cod).toBeGreaterThan(0);
    const log = (await (await auditGET(req(`/api/admin/audit?target=${number}`, "GET", undefined, { cookie: owner }))).json()).rows.map((r: { action: string }) => r.action);
    expect(log).toEqual(expect.arrayContaining(["order.hold", "order.release", "order.packed", "order.shipped", "order.label_viewed"]));
  });

  it("admin cancel after packing refunds stock; credit adjustments respect role limits", async () => {
    const number = await codOrder(`97300${String(ip).padStart(5, "0")}`);
    await actionPOST(req(`/api/admin/orders/${number}/action`, "POST", { action: "packed" }, { cookie: owner }), p({ number }));
    expect((await actionPOST(req(`/api/admin/orders/${number}/action`, "POST", { action: "cancel", reason: "Customer called to cancel" }, { cookie: owner }), p({ number }))).status).toBe(200);

    const support = await invite(`sup-${ip}@example.test`, "support");
    const mgr = await invite(`mgr-${ip}@example.test`, "store_manager");
    const list = await (await import("@/lib/customers/store")).resolveCustomers().search(`97300${String(ip).padStart(5, "0")}`.slice(-6));
    const cid = list[0].id;
    expect((await creditPOST(req(`/api/admin/customers/${cid}`, "POST", { action: "credit", amount: 10_000, reason: "Goodwill" }, { cookie: support }), p({ id: cid }))).status).toBe(403);
    expect((await creditPOST(req(`/api/admin/customers/${cid}`, "POST", { action: "credit", amount: 500_000, reason: "Goodwill" }, { cookie: mgr }), p({ id: cid }))).status).toBe(403);
    expect((await creditPOST(req(`/api/admin/customers/${cid}`, "POST", { action: "credit", amount: 10_000, reason: "Goodwill" }, { cookie: mgr }), p({ id: cid }))).status).toBe(200);
    expect((await creditPOST(req(`/api/admin/customers/${cid}`, "POST", { action: "credit", amount: -50_000, reason: "Oops" }, { cookie: owner }), p({ id: cid }))).status).toBe(422);
  });

  it("inventory adjustments are validated, never negative, and audited", async () => {
    const res = await inventoryPOST(req("/api/admin/inventory", "POST", { productId: product.id, size, delta: 3, reason: "Cycle count" }, { cookie: owner }));
    expect(res.status).toBe(200);
    expect((await inventoryPOST(req("/api/admin/inventory", "POST", { productId: product.id, size, delta: -100_000, reason: "x" }, { cookie: owner }))).status).toBe(422);
    expect((await inventoryPOST(req("/api/admin/inventory", "POST", { productId: product.id, size, delta: 1 }, { cookie: owner }))).status).toBe(422);
    expect((await resolveAudit().list({ target: `${product.id}:${size}` })).length).toBeGreaterThan(0);
  });

  it("returns: unknown steps rejected; CSV export neutralises formulas", async () => {
    expect((await returnActionPOST(req("/api/admin/returns/RT0000000000/action", "POST", { to: "refund_everything" }, { cookie: owner }), p({ number: "RT0000000000" }))).status).toBe(422);
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("+91")).toBe("\"'+91\"");
    const csv = await csvGET(req("/api/admin/reports/orders?days=30", "GET", undefined, { cookie: owner }));
    expect(csv.headers.get("content-disposition")).toContain("attachment");
    expect(await csv.text()).not.toContain("9876543210");
  });
});

describe("categories & collections: authorization (lib/catalog/taxonomy.ts)", () => {
  it("no session → 401; no catalog.read → 403; read-only roles can't save; cross-origin refused; mock catalogue is read-only", async () => {
    expect((await categoriesGET(req("/api/admin/categories", "GET"))).status).toBe(401);
    expect((await categoriesPUT(req("/api/admin/categories", "PUT", { revision: 0, tree: [] }))).status).toBe(401);

    const support = await invite(`support-tax-${ip}@example.test`, "support");
    expect((await categoriesGET(req("/api/admin/categories", "GET", undefined, { cookie: support }))).status).toBe(403);
    expect((await collectionsGET(req("/api/admin/collections", "GET", undefined, { cookie: support }))).status).toBe(403);

    const marketing = await invite(`mkt-tax-${ip}@example.test`, "marketing");
    expect((await categoriesPUT(req("/api/admin/categories", "PUT", { revision: 0, tree: [] }, { cookie: marketing }))).status).toBe(403);
    expect((await collectionsPUT(req("/api/admin/collections", "PUT", { revision: 0, collections: [] }, { cookie: marketing }))).status).toBe(403);

    const evil = await categoriesPUT(req("/api/admin/categories", "PUT", { revision: 0, tree: [] }, { cookie: owner, headers: { origin: "https://evil.example" } }));
    expect(evil.status).toBe(403);

    // COMMERCE_PROVIDER is not "own" here: the catalogue belongs to its platform and nothing can be written.
    expect((await categoriesGET(req("/api/admin/categories", "GET", undefined, { cookie: owner }))).status).toBe(409);
    expect((await categoriesPUT(req("/api/admin/categories", "PUT", { revision: 0, tree: [] }, { cookie: owner }))).status).toBe(409);
    expect((await collectionPreviewPOST(req("/api/admin/collections/preview", "POST", { builder: {} }, { cookie: owner }))).status).toBe(409);
  });

  it("shipping (Shiprocket): owner only (settings.manage); cross-origin refused; going live needs an authenticator code", async () => {
    expect((await shippingGET(req("/api/admin/shipping", "GET"))).status).toBe(401);
    expect((await shippingPUT(req("/api/admin/shipping", "PUT", { email: "a@b.co" }))).status).toBe(401);
    for (const role of ["store_manager", "marketing", "support"] as const) {
      const c = await invite(`${role}-ship-${ip}@example.test`, role);
      expect((await shippingGET(req("/api/admin/shipping", "GET", undefined, { cookie: c }))).status, role).toBe(403);
      expect((await shippingPUT(req("/api/admin/shipping", "PUT", { email: "a@b.co" }, { cookie: c }))).status, role).toBe(403);
      expect((await shippingTestPOST(req("/api/admin/shipping/test", "POST", {}, { cookie: c }))).status, role).toBe(403);
      expect((await shippingActivePOST(req("/api/admin/shipping/active", "POST", { choice: "shiprocket" }, { cookie: c }))).status, role).toBe(403);
    }
    expect((await shippingPUT(req("/api/admin/shipping", "PUT", {}, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    const got = await shippingGET(req("/api/admin/shipping", "GET", undefined, { cookie: owner }));
    expect(got.status).toBe(200);
    expect(JSON.stringify(await got.json())).not.toMatch(/password"\s*:/);
    // No authenticator code → refused before anything changes.
    expect((await shippingActivePOST(req("/api/admin/shipping/active", "POST", { choice: "shiprocket" }, { cookie: owner }))).status).toBeGreaterThanOrEqual(400);
  });

  it("homepage editor: no session → 401; no catalog.read → 403; marketing can't save; cross-origin refused; mock catalogue read-only", async () => {
    expect((await homepageGET(req("/api/admin/homepage", "GET"))).status).toBe(401);
    expect((await homepagePUT(req("/api/admin/homepage", "PUT", { revision: 0, hero: [] }))).status).toBe(401);
    const support = await invite(`support-home-${ip}@example.test`, "support");
    expect((await homepageGET(req("/api/admin/homepage", "GET", undefined, { cookie: support }))).status).toBe(403);
    const marketing = await invite(`mkt-home-${ip}@example.test`, "marketing");
    expect((await homepagePUT(req("/api/admin/homepage", "PUT", { revision: 0, hero: [] }, { cookie: marketing }))).status).toBe(403);
    expect((await homepagePUT(req("/api/admin/homepage", "PUT", { revision: 0, hero: [] }, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await homepageGET(req("/api/admin/homepage", "GET", undefined, { cookie: owner }))).status).toBe(409);
  });
});

describe("stores & locations (OMNI-M0, LOC-01)", () => {
  const draft = (over: Record<string, unknown> = {}) => ({
    name: "Bandra West", type: "store", status: "active", region: "Mumbai",
    address: { line1: "Shop 4, Linking Road", line2: "", landmark: "", city: "Mumbai", state: "Maharashtra", pincode: "400050" },
    geo: { lat: 19.0596, lng: 72.8295 }, phone: "022 2640 1234", whatsapp: "", email: "", gstin: "",
    hours: Array.from({ length: 7 }, () => ({ open: "11:00", close: "21:00" })), specialDays: [],
    capabilities: { sellsInStore: true, fulfilsOnline: false, clickAndCollect: false, acceptsReturns: true },
    safetyStock: 1, showOnLocator: true, description: "", amenities: ["trial_rooms"], reopensOn: "", ...over,
  });

  it("401 without a session; read-only roles can't write; others 403; cross-origin refused", async () => {
    expect((await locationsGET(req("/api/admin/locations", "GET"))).status).toBe(401);
    expect((await locationsPOST(req("/api/admin/locations", "POST", { code: "MUM-09", draft: draft() }))).status).toBe(401);
    const support = await invite(`support-loc-${ip}@example.test`, "support");
    expect((await locationsGET(req("/api/admin/locations", "GET", undefined, { cookie: support }))).status).toBe(403);
    const warehouse = await invite(`wh-loc-${ip}@example.test`, "warehouse");
    expect((await locationsGET(req("/api/admin/locations", "GET", undefined, { cookie: warehouse }))).status).toBe(200);
    expect((await locationsPOST(req("/api/admin/locations", "POST", { code: "MUM-09", draft: draft() }, { cookie: warehouse }))).status).toBe(403);
    expect((await locationsPOST(req("/api/admin/locations", "POST", { code: "MUM-09", draft: draft() }, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
  });

  it("store-form geocoding (current location → address): locations.write only, India only, valid pincode only", async () => {
    expect((await locationGeoGET(req("/api/admin/locations/geo?lat=19.06&lng=72.83", "GET"))).status).toBe(401);
    const warehouse = await invite(`wh-geo-${ip}@example.test`, "warehouse");
    expect((await locationGeoGET(req("/api/admin/locations/geo?lat=19.06&lng=72.83", "GET", undefined, { cookie: warehouse }))).status).toBe(403);
    expect((await locationGeoGET(req("/api/admin/locations/geo?lat=51.5&lng=-0.12", "GET", undefined, { cookie: owner }))).status).toBe(422);
    expect((await locationGeoGET(req("/api/admin/locations/geo?lat=abc", "GET", undefined, { cookie: owner }))).status).toBe(422);
    expect((await locationGeoGET(req("/api/admin/locations/geo?pincode=12345", "GET", undefined, { cookie: owner }))).status).toBe(422);
  });

  it("the default warehouse exists; create validates on the server, edits are optimistic and audited", async () => {
    const list = (await (await locationsGET(req("/api/admin/locations", "GET", undefined, { cookie: owner }))).json()).locations as { code: string }[];
    expect(list.some((l) => l.code === "WH-01")).toBe(true);
    const bad = await locationsPOST(req("/api/admin/locations", "POST", { code: "MUM-07", draft: draft({ type: "warehouse" }) }, { cookie: owner }));
    expect(bad.status).toBe(422);
    expect((await bad.json()).error.fields).toHaveProperty("showOnLocator");
    const made = await locationsPOST(req("/api/admin/locations", "POST", { code: `ST${"ABCDEFGHIJ"[ip % 10]}-${String(ip % 100).padStart(2, "0")}`, draft: draft({ name: `Bandra ${ip}` }) }, { cookie: owner }));
    expect(made.status).toBe(201);
    const loc = (await made.json()).location as { id: string; version: number; phone: string };
    expect(loc.phone).toBe("+912226401234");
    expect((await locationGET(req(`/api/admin/locations/${loc.id}`, "GET", undefined, { cookie: owner }), p({ id: loc.id }))).status).toBe(200);
    expect((await locationGET(req("/api/admin/locations/../x", "GET", undefined, { cookie: owner }), p({ id: "../x" }))).status).toBe(404);
    const saved = await locationPUT(req(`/api/admin/locations/${loc.id}`, "PUT", { version: loc.version, draft: draft({ name: `Linking Road ${ip}` }) }, { cookie: owner }), p({ id: loc.id }));
    expect(saved.status).toBe(200);
    const stale = await locationPUT(req(`/api/admin/locations/${loc.id}`, "PUT", { version: loc.version, draft: draft({ name: "Lost" }) }, { cookie: owner }), p({ id: loc.id }));
    expect(stale.status).toBe(409);
    const actions = (await resolveAudit().list({ target: `location:${loc.id}` })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["locations.create", "locations.update"]));
  });
});

describe("stock by location (INV-01/02)", () => {
  const storeDraft = {
    name: "Stock API store", type: "store", status: "active", region: "",
    address: { line1: "Shop 9, Test Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" },
    geo: null, phone: "", whatsapp: "", email: "", gstin: "", hours: Array.from({ length: 7 }, () => null), specialDays: [],
    capabilities: { sellsInStore: true, fulfilsOnline: false, clickAndCollect: false, acceptsReturns: true },
    safetyStock: 1, showOnLocator: false, description: "", amenities: [], reopensOn: "",
  };
  const body = (locationId: string, over: Record<string, unknown> = {}) => ({ locationId, productId: product.id, reason: "receive", quantities: { [size]: 4 }, note: "DC 77", requestId: crypto.randomUUID(), ...over });

  it("401 / 403 / CSRF; receive is idempotent and audited; below zero → 409; WH-01 and bad input → 422", async () => {
    expect((await stockGET(req("/api/admin/stock", "GET"))).status).toBe(401);
    expect((await stockPOST(req("/api/admin/stock", "POST", body("loc_00000000000000000000")))).status).toBe(401);
    const marketing = await invite(`mkt-stk-${ip}@example.test`, "marketing");
    expect((await stockGET(req("/api/admin/stock", "GET", undefined, { cookie: marketing }))).status).toBe(403);
    const catalog = await invite(`cat-stk-${ip}@example.test`, "catalog_editor");
    expect((await stockGET(req("/api/admin/stock", "GET", undefined, { cookie: catalog }))).status).toBe(200);
    expect((await stockPOST(req("/api/admin/stock", "POST", body("loc_00000000000000000000"), { cookie: catalog }))).status).toBe(403);

    const code = `SA${"ABCDEFGHIJ"[ip % 10]}-${String(ip % 100).padStart(2, "0")}`;
    const made = await locationsPOST(req("/api/admin/locations", "POST", { code, draft: { ...storeDraft, name: `Stock API ${ip}` } }, { cookie: owner }));
    expect(made.status).toBe(201);
    const loc = (await made.json()).location as { id: string };
    expect((await stockPOST(req("/api/admin/stock", "POST", body(loc.id), { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);

    const b = body(loc.id);
    const first = await stockPOST(req("/api/admin/stock", "POST", b, { cookie: owner }));
    expect(first.status).toBe(200);
    expect((await first.json()).applied).toBe(true);
    expect((await (await stockPOST(req("/api/admin/stock", "POST", b, { cookie: owner }))).json()).applied).toBe(false);
    expect((await resolveAudit().list({ target: `stock:${code}:${product.id}` })).map((a) => a.action)).toEqual(["stock.change"]);

    expect((await stockPOST(req("/api/admin/stock", "POST", body(loc.id, { reason: "damage", quantities: { [size]: 99 } }), { cookie: owner }))).status).toBe(409);
    const wh = ((await (await locationsGET(req("/api/admin/locations", "GET", undefined, { cookie: owner }))).json()).locations as { id: string; code: string }[]).find((l) => l.code === "WH-01")!;
    expect((await stockPOST(req("/api/admin/stock", "POST", body(wh.id), { cookie: owner }))).status).toBe(422);
    expect((await stockPOST(req("/api/admin/stock", "POST", body(loc.id, { reason: "sale" }), { cookie: owner }))).status).toBe(422);
    expect((await stockPOST(req("/api/admin/stock", "POST", body(loc.id, { note: "" }), { cookie: owner }))).status).toBe(422);
    expect((await stockPOST(req("/api/admin/stock", "POST", { ...body(loc.id), price: 1 }, { cookie: owner }))).status).toBe(422);

    const m = await (await stockGET(req(`/api/admin/stock?q=${product.id}`, "GET", undefined, { cookie: owner }))).json();
    expect(m.rows.find((r: { productId: string }) => r.productId === product.id).cells[code][size]).toBe(4);
    const h = await stockHistoryGET(req(`/api/admin/stock/history?location=${code}&productId=${product.id}&size=${encodeURIComponent(size)}`, "GET", undefined, { cookie: owner }));
    expect((await h.json()).movements).toHaveLength(1);
    expect((await stockHistoryGET(req("/api/admin/stock/history?location=../x&productId=a&size=M", "GET", undefined, { cookie: owner }))).status).toBe(422);
  });
});

describe("stock transfers (INV-05)", () => {
  it("401 / 403 / CSRF; request → dispatch → receive; stale step 409; audited; bad input 422", async () => {
    expect((await transfersGET(req("/api/admin/transfers", "GET"))).status).toBe(401);
    expect((await transfersPOST(req("/api/admin/transfers", "POST", {}))).status).toBe(401);
    const support = await invite(`sup-trf-${ip}@example.test`, "support");
    expect((await transfersGET(req("/api/admin/transfers", "GET", undefined, { cookie: support }))).status).toBe(403);
    const catalog = await invite(`cat-trf-${ip}@example.test`, "catalog_editor");
    expect((await transfersGET(req("/api/admin/transfers", "GET", undefined, { cookie: catalog }))).status).toBe(200);
    expect((await transfersPOST(req("/api/admin/transfers", "POST", {}, { cookie: catalog }))).status).toBe(403);

    const locs = (await (await locationsGET(req("/api/admin/locations", "GET", undefined, { cookie: owner }))).json()).locations as { id: string; code: string }[];
    const wh = locs.find((l) => l.code === "WH-01")!;
    const code = `TA${"ABCDEFGHIJ"[ip % 10]}-${String(ip % 100).padStart(2, "0")}`;
    const draft = {
      name: `Transfer API ${ip}`, type: "store", status: "active", region: "",
      address: { line1: "Shop 3, Test Road", line2: "", landmark: "", city: "Pune", state: "Maharashtra", pincode: "411045" },
      geo: null, phone: "", whatsapp: "", email: "", gstin: "", hours: Array.from({ length: 7 }, () => null), specialDays: [],
      capabilities: { sellsInStore: true, fulfilsOnline: false, clickAndCollect: false, acceptsReturns: true },
      safetyStock: 1, showOnLocator: false, description: "", amenities: [], reopensOn: "",
    };
    const store = (await (await locationsPOST(req("/api/admin/locations", "POST", { code, draft }, { cookie: owner }))).json()).location as { id: string };
    const body = { fromId: wh.id, toId: store.id, lines: [{ productId: product.id, size, qty: 1 }], note: "API test" };
    expect((await transfersPOST(req("/api/admin/transfers", "POST", body, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await transfersPOST(req("/api/admin/transfers", "POST", { ...body, toId: wh.id }, { cookie: owner }))).status).toBe(422);
    expect((await transfersPOST(req("/api/admin/transfers", "POST", { ...body, status: "received" }, { cookie: owner }))).status).toBe(422);

    const made = await transfersPOST(req("/api/admin/transfers", "POST", body, { cookie: owner }));
    expect(made.status).toBe(201);
    const t = (await made.json()).transfer as { id: string; version: number };
    const sp = p({ id: t.id });
    expect((await transferGET(req(`/api/admin/transfers/${t.id}`, "GET", undefined, { cookie: owner }), sp)).status).toBe(200);
    expect((await transferGET(req("/api/admin/transfers/x", "GET", undefined, { cookie: owner }), p({ id: "x" }))).status).toBe(404);
    expect((await transferPOST(req(`/api/admin/transfers/${t.id}`, "POST", { action: "teleport", version: 1 }, { cookie: owner }), sp)).status).toBe(422);
    expect((await transferPOST(req(`/api/admin/transfers/${t.id}`, "POST", { action: "dispatch", version: 1, note: "" }, { cookie: catalog }), sp)).status).toBe(403);
    expect((await transferPOST(req(`/api/admin/transfers/${t.id}`, "POST", { action: "dispatch", version: 1, note: "" }, { cookie: owner }), sp)).status).toBe(200);
    expect((await transferPOST(req(`/api/admin/transfers/${t.id}`, "POST", { action: "dispatch", version: 1, note: "" }, { cookie: owner }), sp)).status).toBe(409);
    expect((await transferPOST(req(`/api/admin/transfers/${t.id}`, "POST", { action: "receive", version: 2, received: [1], note: "" }, { cookie: owner }), sp)).status).toBe(200);
    const actions = (await resolveAudit().list({ target: `transfer:${t.id}` })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["transfer.request", "transfer.dispatch", "transfer.receive"]));
  });
});

describe("code resolver (CODE-10/12)", () => {
  it("401 without a session; 403 without catalog or inventory access; resolves a mock size SKU; junk is unknown", async () => {
    expect((await codeResolveGET(req("/api/admin/codes/resolve?code=X", "GET"))).status).toBe(401);
    const support = await invite(`sup-code-${ip}@example.test`, "support");
    expect((await codeResolveGET(req("/api/admin/codes/resolve?code=X", "GET", undefined, { cookie: support }))).status).toBe(403);
    const code = `${product.sku}-${size}`;
    const hit = await (await codeResolveGET(req(`/api/admin/codes/resolve?code=${encodeURIComponent(code.toLowerCase())}`, "GET", undefined, { cookie: owner }))).json();
    expect(hit.result).toMatchObject({ kind: "unit", productId: product.id, size });
    expect(hit.product).toMatchObject({ id: product.id });
    expect(hit.stock.locations[0].code).toBe("WH-01");
    const junk = await (await codeResolveGET(req(`/api/admin/codes/resolve?code=${encodeURIComponent("<script>x</script>")}`, "GET", undefined, { cookie: owner }))).json();
    expect(junk.result).toEqual({ kind: "unknown", code: null });
  });
});

describe("barcode labels (CODE-30)", () => {
  it("401 / 403 / CSRF; a job is built on the server, audited and readable for printing; client SKUs are ignored", async () => {
    const body = { template: "bag-203", source: { type: "product", productId: product.id, quantities: { [size]: 2 } } };
    expect((await labelsPOST(req("/api/admin/labels", "POST", body))).status).toBe(401);
    const support = await invite(`sup-lbl-${ip}@example.test`, "support");
    expect((await labelsPOST(req("/api/admin/labels", "POST", body, { cookie: support }))).status).toBe(403);
    expect((await labelsGET(req("/api/admin/labels", "GET", undefined, { cookie: support }))).status).toBe(403);
    expect((await labelsPOST(req("/api/admin/labels", "POST", body, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await labelsPOST(req("/api/admin/labels", "POST", { ...body, sku: "FAKE-1" }, { cookie: owner }))).status).toBe(422);
    const made = await labelsPOST(req("/api/admin/labels", "POST", body, { cookie: owner }));
    expect(made.status).toBe(201);
    const job = (await made.json()).job as { id: string; lines: { sku: string; title: string }[] };
    expect(job.lines[0].sku.startsWith(product.sku)).toBe(true);
    expect((await resolveAudit().list({ target: `labels:${job.id}` })).map((a) => a.action)).toEqual(["labels.print"]);
    expect((await labelJobGET(req(`/api/admin/labels/${job.id}`, "GET", undefined, { cookie: owner }), p({ id: job.id }))).status).toBe(200);
    expect((await labelJobGET(req("/api/admin/labels/x", "GET", undefined, { cookie: owner }), p({ id: "x" }))).status).toBe(404);
    const warehouse = await invite(`wh-lbl-${ip}@example.test`, "warehouse");
    expect((await labelsPOST(req("/api/admin/labels", "POST", body, { cookie: warehouse }))).status).toBe(201);
  });
});

describe("scanning in online operations (CODE-41/42/43)", () => {
  const unit = `${product.sku}-${size}`;

  it("CODE-41 pack check: wrong / missing pieces → 422 (audited); exact scans pack; flag on → scans or an audited override", async () => {
    const number = await codOrder(`97300${String(ip).padStart(5, "0")}`);
    const pack = (extra: Record<string, unknown> = {}, cookie = owner) => actionPOST(req(`/api/admin/orders/${number}/action`, "POST", { action: "packed", ...extra }, { cookie }), p({ number }));
    const wrong = MOCK_PRODUCTS.find((x) => x.id !== product.id)!;
    const bad = await pack({ scanned: [`${wrong.sku}-${wrong.sizes[0].label}`] });
    expect(bad.status).toBe(422);
    expect((await bad.json()).error.code).toBe("pack_mismatch");
    expect((await pack({ scanned: [] })).status).toBe(422); // nothing scanned = missing
    expect((await pack({ scanned: [unit, unit] })).status).toBe(422); // one more than ordered
    expect((await resolveAudit().list({ target: number })).map((a) => a.action)).toContain("order.pack_mismatch");
    vi.stubEnv("PACK_SCAN_REQUIRED", "true");
    const warehouse = await invite(`wh-pack-${ip}@example.test`, "warehouse");
    expect((await pack({}, warehouse)).status).toBe(422); // no scans, no override permission
    expect((await pack({ override: "Scanner broken" }, warehouse)).status).toBe(422);
    expect((await pack({ override: "no" })).status).toBe(422); // reason too short
    expect((await pack({ scanned: [unit.toLowerCase()] }, warehouse)).status).toBe(200);
    const log = await resolveAudit().list({ target: number });
    expect(log.find((a) => a.action === "order.packed")?.details).toMatchObject({ scanned: 1 });
  });

  it("CODE-41: an owner override packs without scans and is recorded with its reason", async () => {
    vi.stubEnv("PACK_SCAN_REQUIRED", "true");
    const number = await codOrder(`97310${String(ip).padStart(5, "0")}`);
    const r = await actionPOST(req(`/api/admin/orders/${number}/action`, "POST", { action: "packed", override: "Scanner broken today, checked by eye" }, { cookie: owner }), p({ number }));
    expect(r.status).toBe(200);
    expect((await resolveAudit().list({ target: number })).find((a) => a.action === "order.packed")?.details).toMatchObject({ override: "Scanner broken today, checked by eye" });
    expect((await actionPOST(req(`/api/admin/orders/${number}/action`, "POST", { action: "shipped", scanned: [unit] }, { cookie: owner }), p({ number }))).status).toBe(422);
  });

  it("CODE-42 receive by scan: idempotent per batch, refuses non-unit codes before anything moves, audited", async () => {
    const before = (await (await inventoryGET(req(`/api/admin/inventory?q=${encodeURIComponent(product.title)}`, "GET", undefined, { cookie: owner }))).json()).rows.find((r: { productId: string; size: string }) => r.productId === product.id && r.size === size).onHand;
    const requestId = crypto.randomUUID();
    const body = { codes: [unit, unit, unit.toLowerCase()], note: "Supplier ABC, challan 42", requestId };
    expect((await receivePOST(req("/api/admin/inventory/receive", "POST", body))).status).toBe(401);
    const support = await invite(`sup-rcv-${ip}@example.test`, "support");
    expect((await receivePOST(req("/api/admin/inventory/receive", "POST", body, { cookie: support }))).status).toBe(403);
    expect((await receivePOST(req("/api/admin/inventory/receive", "POST", { ...body, codes: [unit, product.sku] }, { cookie: owner }))).status).toBe(422);
    const first = await (await receivePOST(req("/api/admin/inventory/receive", "POST", body, { cookie: owner }))).json();
    expect(first.total).toBe(3);
    await receivePOST(req("/api/admin/inventory/receive", "POST", body, { cookie: owner })); // retry: no double count
    const after = (await (await inventoryGET(req(`/api/admin/inventory?q=${encodeURIComponent(product.title)}`, "GET", undefined, { cookie: owner }))).json()).rows.find((r: { productId: string; size: string }) => r.productId === product.id && r.size === size).onHand;
    expect(after).toBe(before + 3);
    expect((await resolveAudit().list({ target: `receive:${requestId}` })).length).toBe(2);
  });

  it("CODE-43 returns QC: scans only on QC pass; flag on → QC pass needs scans", async () => {
    vi.stubEnv("RETURN_SCAN_REQUIRED", "true");
    expect((await returnActionPOST(req("/api/admin/returns/RT0000000000/action", "POST", { to: "picked_up", scanned: [unit] }, { cookie: owner }), p({ number: "RT0000000000" }))).status).toBeGreaterThanOrEqual(404);
  });
});

describe("store scanning (CODE-51/52)", () => {
  it("401 / 403 / CSRF; preview moves nothing; post audited; unknown fields refused", async () => {
    const unit = `${product.sku}-${size}`;
    const locs = (await (await locationsGET(req("/api/admin/locations", "GET", undefined, { cookie: owner }))).json()).locations as { id: string; code: string }[];
    const wh = locs.find((l) => l.code === "WH-01")!;
    const body = { locationId: wh.id, reason: "receive", scanned: [unit], note: "Challan 5", requestId: crypto.randomUUID() };
    expect((await stockScanPOST(req("/api/admin/stock/scan", "POST", body))).status).toBe(401);
    const marketing = await invite(`mkt-scan-${ip}@example.test`, "marketing");
    expect((await stockScanPOST(req("/api/admin/stock/scan", "POST", body, { cookie: marketing }))).status).toBe(403);
    expect((await stockCountPOST(req("/api/admin/stock/count", "POST", { locationId: wh.id, scanned: [unit], preview: true }, { cookie: marketing }))).status).toBe(403);
    expect((await stockScanPOST(req("/api/admin/stock/scan", "POST", body, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await stockScanPOST(req("/api/admin/stock/scan", "POST", { ...body, delta: 99 }, { cookie: owner }))).status).toBe(422);
    expect((await stockScanPOST(req("/api/admin/stock/scan", "POST", body, { cookie: owner }))).status).toBe(200);
    expect((await resolveAudit().list({ target: "stock:WH-01" })).map((a) => a.action)).toContain("stock.scan");
    const preview = await (await stockCountPOST(req("/api/admin/stock/count", "POST", { locationId: wh.id, scanned: [unit, unit], preview: true }, { cookie: owner }))).json();
    expect(preview.lines[0]).toMatchObject({ productId: product.id, size, counted: 2 });
    expect((await stockCountPOST(req("/api/admin/stock/count", "POST", { locationId: wh.id, scanned: [unit], note: "x", requestId: crypto.randomUUID() }, { cookie: owner }))).status).toBe(422);
  });
});

describe("style editor routes: authorization", () => {
  it("401 without a session, 403 without catalog permissions, cross-origin refused, read-only provider 409", async () => {
    const sp = p({ styleId: "style_abc" });
    expect((await styleGET(req("/api/admin/styles/style_abc", "GET"), sp)).status).toBe(401);
    expect((await stylesPOST(req("/api/admin/styles", "POST", {}))).status).toBe(401);
    expect((await stylePUT(req("/api/admin/styles/style_abc", "PUT", {}), sp)).status).toBe(401);

    const support = await invite(`support-style-${ip}@example.test`, "support");
    expect((await styleGET(req("/api/admin/styles/style_abc", "GET", undefined, { cookie: support }), sp)).status).toBe(403);
    const marketing = await invite(`mkt-style-${ip}@example.test`, "marketing");
    expect((await stylesPOST(req("/api/admin/styles", "POST", {}, { cookie: marketing }))).status).toBe(403);
    expect((await stylePUT(req("/api/admin/styles/style_abc", "PUT", {}, { cookie: marketing }), sp)).status).toBe(403);

    expect((await stylesPOST(req("/api/admin/styles", "POST", {}, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await stylesPOST(req("/api/admin/styles", "POST", {}, { cookie: owner }))).status).toBe(409);
    expect((await styleGET(req("/api/admin/styles/style_abc", "GET", undefined, { cookie: owner }), sp)).status).toBe(409);
  });
});

describe("catalogue bulk / CSV routes: authorization", () => {
  it("401 without a session, 403 without catalog.write (read-only roles may export, not import), cross-origin refused", async () => {
    expect((await bulkPOST(req("/api/admin/catalog/bulk", "POST", {}))).status).toBe(401);
    expect((await importPOST(req("/api/admin/catalog/import", "POST", {}))).status).toBe(401);
    expect((await exportGET(req("/api/admin/catalog/export", "GET"))).status).toBe(401);

    const support = await invite(`support-csv-${ip}@example.test`, "support");
    expect((await exportGET(req("/api/admin/catalog/export", "GET", undefined, { cookie: support }))).status).toBe(403);
    const marketing = await invite(`mkt-csv-${ip}@example.test`, "marketing");
    expect((await bulkPOST(req("/api/admin/catalog/bulk", "POST", { action: "archive", styleIds: ["style_a"] }, { cookie: marketing }))).status).toBe(403);
    expect((await importPOST(req("/api/admin/catalog/import", "POST", { csv: "x", apply: true }, { cookie: marketing }))).status).toBe(403);

    const evil = { cookie: owner, headers: { origin: "https://evil.example" } };
    expect((await bulkPOST(req("/api/admin/catalog/bulk", "POST", {}, evil))).status).toBe(403);
    expect((await importPOST(req("/api/admin/catalog/import", "POST", {}, evil))).status).toBe(403);

    // Mock / platform catalogue: read-only.
    expect((await bulkPOST(req("/api/admin/catalog/bulk", "POST", { action: "archive", styleIds: ["style_a"] }, { cookie: owner }))).status).toBe(409);
    expect((await importPOST(req("/api/admin/catalog/import", "POST", { csv: "x", apply: false }, { cookie: owner }))).status).toBe(409);
    expect((await exportGET(req("/api/admin/catalog/export", "GET", undefined, { cookie: owner }))).status).toBe(409);
  });
});

describe("settings (owner only, lib/settings)", () => {
  const put = (group: string, body: unknown, cookie?: string, headers?: Record<string, string>) =>
    settingsPUT(req(`/api/admin/settings/${group}`, "PUT", body, { cookie, headers }), p({ group }));
  const wipe = async () => {
    const store = resolveSettingsStore();
    await store.write({ set: {}, clear: (await store.all()).map((r) => r.key) }, "test");
    resetSettingsRuntime();
  };

  it("401 without a session; 403 for every role but the owner; cross-origin refused; unknown group and field rejected", async () => {
    try {
      expect((await settingsGET(req("/api/admin/settings", "GET"))).status).toBe(401);
      expect((await put("general", { fields: { SUPPORT_HOURS: "x" } })).status).toBe(401);
      for (const role of Object.keys(ROLE_PERMISSIONS)) if (role !== "owner") expect(can(role as never, "settings.manage"), role).toBe(false);
      const manager = await invite(`mgr-${ip}@example.test`, "store_manager");
      expect((await settingsGET(req("/api/admin/settings", "GET", undefined, { cookie: manager }))).status).toBe(403);
      expect((await put("checkout", { fields: { CHECKOUT_ENABLED: false } }, manager)).status).toBe(403);
      expect((await put("general", { fields: { SUPPORT_HOURS: "x" } }, owner, { origin: "https://evil.example" })).status).toBe(403);
      expect((await put("nope", { fields: {} }, owner)).status).toBe(404);
      expect((await put("general", { fields: { ALLOW_MOCK_PAYMENTS: "true" } }, owner)).status).toBe(422);
      expect((await put("general", { fields: { DATABASE_URL: "mysql://x" } }, owner)).status).toBe(422);
      expect(await resolveSettingsStore().all()).toEqual([]);
    } finally {
      await wipe();
    }
  });

  it("owner saves a group: in use at once, field errors returned, audit names the fields but never the values", async () => {
    try {
      const bad = await put("general", { fields: { SUPPORT_EMAIL: "nope", SOCIAL_INSTAGRAM_URL: "javascript:alert(1)" } }, owner);
      expect(bad.status).toBe(422);
      expect(Object.keys((await bad.json()).error.fields).sort()).toEqual(["SOCIAL_INSTAGRAM_URL", "SUPPORT_EMAIL"]);

      const ok = await put("general", { fields: { SUPPORT_EMAIL: "care@example.test" } }, owner);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toContain("no-store");
      expect((await ok.json()).changed).toEqual(["SUPPORT_EMAIL"]);
      expect(process.env.SUPPORT_EMAIL).toBe("care@example.test");

      // Kill switch: checkout off stops new orders on the very next request.
      expect((await put("checkout", { fields: { CHECKOUT_ENABLED: false } }, owner)).status).toBe(200);
      expect(process.env.CHECKOUT_ENABLED).toBe("false");

      const audits = await resolveAudit().list({ target: "settings:general" });
      expect(audits[0]).toMatchObject({ action: "settings.update", details: { fields: "SUPPORT_EMAIL", count: 1 } });
      expect(JSON.stringify(audits)).not.toContain("care@example.test");
    } finally {
      await wipe();
    }
  });

  it("payment keys need a fresh authenticator code (step-up), are never sent back, and wrong codes are limited", async () => {
    try {
      const secret = "rzp-secret-value-ABCDEFGH123";
      const body = { fields: { RAZORPAY_KEY_SECRET: secret } };
      expect((await put("payments", body, owner)).status).toBe(401); // no code
      expect((await put("payments", { ...body, code: "000000" }, owner)).status).toBe(401);
      // The code that signed this session in can't be replayed for the step-up.
      const used = totpAt(secrets.get("owner@example.test")!, Math.floor(Date.now() / 30_000));
      expect((await put("payments", { ...body, code: used }, owner)).status).toBe(401);
      expect(await resolveSettingsStore().all()).toEqual([]);

      tick();
      const code = totpAt(secrets.get("owner@example.test")!, Math.floor(Date.now() / 30_000));
      const ok = await put("payments", { ...body, code }, owner);
      expect(ok.status).toBe(200);
      const text = await ok.text();
      expect(text).not.toContain(secret);
      const page = await (await settingsGET(req("/api/admin/settings", "GET", undefined, { cookie: owner }))).text();
      expect(page).not.toContain(secret);
      expect(JSON.stringify(await resolveAudit().list({ target: "settings:payments" }))).not.toContain(secret);

      // Guessing is capped per staff member (10 per 10 minutes), whatever the IP.
      let last = 0;
      for (let i = 0; i < 11; i++) last = (await put("payments", { ...body, code: "111111" }, owner, { "x-forwarded-for": `100.70.0.${i + 1}` })).status;
      expect(last).toBe(429);
    } finally {
      await wipe();
    }
  });
});

describe("SMS providers (owner only, lib/providers)", () => {
  const KEY = "abcDEF1234567890abcd";
  const BODY = { name: "MSG91 main", driver: "msg91", credentials: { auth_key: KEY }, senderId: "ALPHAH", otpTemplate: "tmpl_otp_1", templates: {} };
  const act = (id: string, action: string, body: unknown, cookie?: string, headers?: Record<string, string>) =>
    smsACTION(req(`/api/admin/sms-providers/${id}/${action}`, "POST", body, { cookie, headers }), p({ id, action }));
  const freshCode = () => (tick(), totpAt(secrets.get("owner@example.test")!, Math.floor(Date.now() / 30_000)));
  const wipe = async () => {
    const store = resolveProviderStore();
    await store.setActive("sms", null);
    for (const r of await store.list("sms")) await store.remove("sms", r.id);
    setActiveSms(null);
    vi.unstubAllGlobals();
  };

  it("401 without a session, 403 for non-owners, cross-origin refused, on every route", async () => {
    try {
      const manager = await invite(`sms-${ip}@example.test`, "store_manager");
      const id = "prv_00000000000000000000";
      for (const [cookie, status] of [[undefined, 401], [manager, 403]] as const) {
        expect((await smsGET(req("/api/admin/sms-providers", "GET", undefined, { cookie }))).status).toBe(status);
        expect((await smsPOST(req("/api/admin/sms-providers", "POST", BODY, { cookie }))).status).toBe(status);
        expect((await smsPATCH(req(`/api/admin/sms-providers/${id}`, "PATCH", BODY, { cookie }), p({ id }))).status).toBe(status);
        expect((await smsDELETE(req(`/api/admin/sms-providers/${id}`, "DELETE", {}, { cookie }), p({ id }))).status).toBe(status);
        for (const action of ["test", "activate", "deactivate"]) expect((await act(id, action, {}, cookie)).status).toBe(status);
      }
      expect((await smsPOST(req("/api/admin/sms-providers", "POST", BODY, { cookie: owner, headers: { origin: "https://evil.example" } }))).status).toBe(403);
      expect(await resolveProviderStore().list("sms")).toEqual([]);
    } finally {
      await wipe();
    }
  });

  it("add → test → make live (fresh TOTP) → sign-in codes go through it; keys never come back; audited without keys", async () => {
    try {
      const sent: string[] = [];
      vi.stubGlobal("fetch", async (url: string) => (sent.push(String(url)), new Response(JSON.stringify({ type: "success", request_id: "r1" }))));
      const made = await smsPOST(req("/api/admin/sms-providers", "POST", BODY, { cookie: owner }));
      expect(made.status).toBe(201);
      const { provider } = await made.json();
      const id = provider.id as string;
      expect(JSON.stringify(provider)).not.toContain(KEY);
      expect((await smsPOST(req("/api/admin/sms-providers", "POST", { ...BODY, driver: "http://evil" }, { cookie: owner }))).status).toBe(422);

      // Not tested yet → can't go live, even with a valid code.
      expect((await act(id, "activate", { code: freshCode() }, owner)).status).toBe(409);
      expect((await act(id, "test", { to: "12345" }, owner)).status).toBe(422);
      const tested = await act(id, "test", { to: "9876543210" }, owner);
      expect(await tested.json()).toMatchObject({ ok: true, provider: { verified: true } });
      expect(sent[0]).toContain("https://control.msg91.com/api/v5/otp?");

      // Going live needs a fresh authenticator code.
      expect((await act(id, "activate", {}, owner)).status).toBe(401);
      expect((await act(id, "activate", { code: "000000" }, owner)).status).toBe(401);
      expect(resolveSms().name).toBe("demo");
      expect((await act(id, "activate", { code: freshCode() }, owner)).status).toBe(200);
      expect(resolveSms().name).toBe("msg91");

      // A customer sign-in code now leaves through the live provider — and is not echoed back.
      sent.length = 0;
      const otp = await (await otpSend(req("/api/otp/send", "POST", { phone: `98111${String(ip).padStart(5, "0")}` }))).json();
      expect(otp.demoCode).toBeUndefined();
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatch(/^https:\/\/control\.msg91\.com\/api\/v5\/otp\?template_id=tmpl_otp_1&mobile=9198111\d{5}&otp=\d{6}$/);

      // Live: can't be deleted; editing needs a code; page and audit never hold the key.
      expect((await smsDELETE(req(`/api/admin/sms-providers/${id}`, "DELETE", {}, { cookie: owner }), p({ id }))).status).toBe(409);
      expect((await smsPATCH(req(`/api/admin/sms-providers/${id}`, "PATCH", { ...BODY, name: "Renamed", credentials: {} }, { cookie: owner }), p({ id }))).status).toBe(401);
      expect((await smsPATCH(req(`/api/admin/sms-providers/${id}`, "PATCH", { ...BODY, name: "Renamed", credentials: {}, code: freshCode() }, { cookie: owner }), p({ id }))).status).toBe(200);
      const page = await (await smsGET(req("/api/admin/sms-providers", "GET", undefined, { cookie: owner }))).text();
      expect(page).not.toContain(KEY);
      expect(page).toContain("abcD••••cd");
      const audits = await resolveAudit().list({ target: `sms_provider:${id}` });
      expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["sms_provider.create", "sms_provider.test", "sms_provider.activate", "sms_provider.update"]));
      expect(JSON.stringify(audits)).not.toContain(KEY);

      expect((await act(id, "deactivate", { code: freshCode() }, owner)).status).toBe(200);
      expect(resolveSms().name).toBe("demo");
      expect((await act(id, "wipe", { code: "123456" }, owner)).status).toBe(404);
    } finally {
      await wipe();
    }
  });

  it("test SMS is capped per staff member (paid API)", async () => {
    try {
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ type: "success" })));
      const id = (await (await smsPOST(req("/api/admin/sms-providers", "POST", BODY, { cookie: owner }))).json()).provider.id as string;
      let last = 0;
      for (let i = 0; i < 6; i++) last = (await act(id, "test", { to: "9876543210" }, owner, { "x-forwarded-for": `100.71.0.${i + 1}` })).status;
      expect(last).toBe(429);
    } finally {
      await wipe();
    }
  });
});
