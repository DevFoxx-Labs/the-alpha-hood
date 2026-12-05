"use client";

import { type OfflineBill, type OfflineLineInput, offlineBill, offlineNumber, type OfflinePackView } from "@/lib/pos/offline-types";
import { api } from "./api";

/**
 * POS-M7d on the register: the offline pack, the queue of bills made offline, and the last number printed — kept in
 * this browser's local storage (staff device; prices and bills only — no customer data, nothing secret).
 *
 * - `maintain()` (every minute while online): sends queued bills; renews the pack every 30 minutes when nothing is
 *   waiting (closing the old one gives its unused numbers back); prepares one if missing.
 * - `makeBill()` (offline): takes the next number of the pack, prices from the pack, records `last` FIRST, then
 *   queues the bill — so a number is never printed twice, even if the browser crashes in between.
 * - `closeForShift()`: before closing the shift — send everything and close the pack.
 */
const PACK = "ah_pos_offline_pack";
const QUEUE = "ah_pos_offline_queue";
const LAST = "ah_pos_offline_last";
const REJECTED = "ah_pos_offline_rejected";
const RENEW_MS = 30 * 60_000;
/** Prepare is tried at most every 5 minutes (no shift / switched off → quiet retry later). */
let lastPrepareTry = 0;
/** Call after a shift opens so the next maintain() prepares at once. */
export const prepareSoon = () => {
  lastPrepareTry = 0;
};

const read = <T>(k: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const write = (k: string, v: unknown) => localStorage.setItem(k, JSON.stringify(v));

export const offlinePack = () => read<OfflinePackView | null>(PACK, null);
export const offlineQueue = () => read<OfflineBill[]>(QUEUE, []);
export const offlineRejected = () => read<{ number: string; reason: string }[]>(REJECTED, []);
const lastUsed = (pack: OfflinePackView) => {
  const l = read<{ packId: string; seq: number } | null>(LAST, null);
  return l?.packId === pack.id ? l.seq : pack.from - 1;
};

/** Can this register sell offline right now (pack for this shift and person, not expired, numbers left)? */
export function offlineReady(staffId: string, now = Date.now()): { ok: true; pack: OfflinePackView } | { ok: false; reason: string } {
  const pack = offlinePack();
  if (!pack) return { ok: false, reason: "No offline price list on this register (Admin → Settings → Offline selling, and an open shift)." };
  if (pack.staffId !== staffId) return { ok: false, reason: `Offline selling is set up for ${pack.staffName} on this register.` };
  if (Date.parse(pack.expiresAt) < now) return { ok: false, reason: "The offline time is over. Wait for the internet to come back." };
  if (lastUsed(pack) >= pack.to) return { ok: false, reason: "No offline bill numbers left. Wait for the internet to come back." };
  return { ok: true, pack };
}

/** Prices and queues an offline bill; returns it priced for printing. Throws OfflineBillError on a bad bill. */
export function makeBill(pack: OfflinePackView, lines: OfflineLineInput[], tendered: number, now = new Date()) {
  const priced = offlineBill(pack, lines, tendered);
  const seq = lastUsed(pack) + 1;
  if (seq > pack.to) throw new Error("No offline bill numbers left.");
  const bill: OfflineBill = { packId: pack.id, seq, number: offlineNumber(pack, seq), at: now.toISOString(), lines, tendered };
  write(LAST, { packId: pack.id, seq });
  write(QUEUE, [...offlineQueue(), bill]);
  return { bill, priced };
}

type SyncResult = { results: { number: string; status: "recorded" | "already" | "rejected"; reason?: string }[]; closed: { missing: number[] } | null };

/** Sends queued bills (up to 100 at a time); keeps only what wasn't answered. */
async function sendQueue(close: boolean): Promise<{ ok: boolean; message?: string }> {
  const pack = offlinePack();
  if (!pack) return { ok: true };
  for (let round = 0; round < 20; round++) {
    const queue = offlineQueue().filter((b) => b.packId === pack.id);
    const batch = queue.slice(0, 100);
    const last = queue.length <= 100;
    const r = await api<SyncResult>("/api/pos/offline", "POST", { action: "sync", packId: pack.id, bills: batch, ...(close && last ? { close: { lastUsed: lastUsed(pack) } } : {}) });
    if (!r.ok) return { ok: false, message: r.message };
    const done = new Set(r.data.results.map((x) => x.number));
    const rejected = r.data.results.filter((x) => x.status === "rejected").map((x) => ({ number: x.number, reason: x.reason ?? "Rejected" }));
    if (rejected.length) write(REJECTED, [...offlineRejected(), ...rejected].slice(-50));
    write(QUEUE, offlineQueue().filter((b) => !done.has(b.number)));
    if (last) {
      if (close) {
        localStorage.removeItem(PACK);
        localStorage.removeItem(LAST);
      }
      return { ok: true };
    }
  }
  return { ok: false, message: "Too many offline bills to send at once — try again." };
}

/** Online housekeeping (call every minute): send bills, renew / prepare the pack. Errors are quiet (retried). */
export async function maintain(staffId: string): Promise<void> {
  let pack = offlinePack();
  if (pack && offlineQueue().some((b) => b.packId === pack!.id)) {
    await sendQueue(false);
  }
  if (!pack) {
    const cur = await api<{ pack: OfflinePackView | null }>("/api/pos/offline");
    if (cur.ok && cur.data.pack) {
      // A pack left open on the server (e.g. local storage cleared): close it; numbers we can't account for are listed.
      await api("/api/pos/offline", "POST", { action: "close", packId: cur.data.pack.id, lastUsed: null });
    }
  }
  pack = offlinePack();
  const stale = pack && (Date.now() - Date.parse(pack.issuedAt) > RENEW_MS || pack.staffId !== staffId);
  if (pack && stale && !offlineQueue().some((b) => b.packId === pack!.id)) {
    const r = await sendQueue(true);
    if (!r.ok) return;
    pack = null;
  }
  if (!pack && Date.now() - lastPrepareTry > 5 * 60_000) {
    lastPrepareTry = Date.now();
    const r = await api<{ pack: OfflinePackView }>("/api/pos/offline", "POST", { action: "prepare" });
    if (r.ok) {
      write(PACK, r.data.pack);
      localStorage.removeItem(LAST);
    }
  }
}

/** Before closing the shift: send every offline bill and close the pack. */
export async function closeForShift(): Promise<{ ok: boolean; message?: string }> {
  const pack = offlinePack();
  if (!pack) {
    const cur = await api<{ pack: OfflinePackView | null }>("/api/pos/offline");
    if (cur.ok && cur.data.pack) {
      const r = await api("/api/pos/offline", "POST", { action: "close", packId: cur.data.pack.id, lastUsed: null });
      if (!r.ok) return { ok: false, message: r.message };
    }
    return { ok: true };
  }
  return sendQueue(true);
}
