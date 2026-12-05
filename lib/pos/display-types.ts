/**
 * POS-DEV-05 customer screen: shapes shared by the register, the server and the screen (client-safe — no server
 * imports). The register sends a `DisplayState`; the server checks it with `parseDisplayState` before storing it
 * for a tablet. It's what the customer sees at the counter anyway: items, prices, total, savings, the UPI QR and a
 * first name — never a phone number.
 */
export type DisplayLine = { title: string; size: string; qty: number; net: number; mrp: number };
export type DisplayState =
  | { kind: "idle" }
  | { kind: "bag"; lines: DisplayLine[]; total: number; savings: number; customer: string | null }
  | { kind: "upi"; amount: number; qr: string; expiresAt: string }
  | { kind: "done"; number: string; total: number; savings: number; change: number };

/** Optional purposes the customer can switch on (or off) on a tablet. Never `terms_privacy`. */
export const DISPLAY_CONSENT_PURPOSES = ["marketing_sms", "marketing_whatsapp", "marketing_email", "whatsapp_updates", "alpha_club"] as const;
export type DisplayConsentPurpose = (typeof DISPLAY_CONSENT_PURPOSES)[number];

/** What the tablet gets for a consent question (no customer id). */
export type DisplayConsentView = { id: string; firstName: string | null; purposes: { purpose: DisplayConsentPurpose; on: boolean }[]; expiresAt: string };

export const DISPLAY_CONSENT_LABEL: Record<DisplayConsentPurpose, { en: string; hi: string; note: string }> = {
  marketing_sms: { en: "Offers by SMS", hi: "SMS पर ऑफ़र", note: "New drops, sales and offers by SMS." },
  marketing_whatsapp: { en: "Offers on WhatsApp", hi: "WhatsApp पर ऑफ़र", note: "New drops, sales and offers on WhatsApp." },
  marketing_email: { en: "Offers by email", hi: "ईमेल पर ऑफ़र", note: "New drops, sales and offers by email." },
  whatsapp_updates: { en: "Order updates on WhatsApp", hi: "WhatsApp पर ऑर्डर अपडेट", note: "Order, delivery and return updates. No offers." },
  alpha_club: { en: "Join the Alpha Club (free)", hi: "Alpha Club से जुड़ें (मुफ़्त)", note: "Earn Hood Coins on what you buy, online and in store. Uses your purchase history." },
};

const MAX_LINES = 50;
const int = (v: unknown, max = 1_000_000_000) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= max ? v : null);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : null);

/** Strict allow-list check of a state sent by the register. Returns null when it isn't one of the four shapes. */
export function parseDisplayState(raw: unknown): DisplayState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.kind === "idle") return { kind: "idle" };
  if (o.kind === "bag") {
    if (!Array.isArray(o.lines) || o.lines.length > MAX_LINES) return null;
    const lines: DisplayLine[] = [];
    for (const l of o.lines) {
      const x = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
      const title = text(x.title, 120);
      const size = text(x.size, 16);
      const qty = int(x.qty, 99);
      const net = int(x.net);
      const mrp = int(x.mrp);
      if (title === null || size === null || qty === null || net === null || mrp === null) return null;
      lines.push({ title, size, qty, net, mrp });
    }
    const total = int(o.total);
    const savings = int(o.savings);
    const customer = o.customer === null || o.customer === undefined ? null : text(o.customer, 30);
    if (total === null || savings === null || (o.customer !== null && o.customer !== undefined && customer === null)) return null;
    return { kind: "bag", lines, total, savings, customer };
  }
  if (o.kind === "upi") {
    const amount = int(o.amount);
    const qr = typeof o.qr === "string" && o.qr.length <= 1000 && /^upi:\/\/pay\?/i.test(o.qr) ? o.qr : null;
    const expiresAt = typeof o.expiresAt === "string" && !Number.isNaN(Date.parse(o.expiresAt)) ? new Date(o.expiresAt).toISOString() : null;
    if (amount === null || !qr || !expiresAt) return null;
    return { kind: "upi", amount, qr, expiresAt };
  }
  if (o.kind === "done") {
    const number = typeof o.number === "string" && /^[A-Z0-9/-]{1,20}$/.test(o.number) ? o.number : null;
    const total = int(o.total);
    const savings = int(o.savings);
    const change = int(o.change);
    if (!number || total === null || savings === null || change === null) return null;
    return { kind: "done", number, total, savings, change };
  }
  return null;
}
