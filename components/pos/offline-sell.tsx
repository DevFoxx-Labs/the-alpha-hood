"use client";

import { Cancel01Icon, PrinterIcon, WifiDisconnected01Icon } from "@hugeicons/core-free-icons";
import { type FormEvent, useMemo, useState } from "react";
import { AButton, AIcon, AInput } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import { type OfflineItem, type OfflineLineInput, offlineBill, type OfflinePackView } from "@/lib/pos/offline-types";
import type { PosSale } from "@/lib/pos/sale-types";
import { makeBill, offlineQueue, offlineReady } from "./offline-engine";
import { Receipt } from "./receipt";
import { useT } from "./i18n";

/**
 * POS-M7d: selling while the register is offline. Cash only, no customer / coupon / discount / return / wallet,
 * prices from the offline price list, numbers from this register's offline block. Every bill is queued on the
 * device and sent (and checked again) when the internet is back.
 */
export function OfflineSell({ staffId }: { staffId: string }) {
  const t = useT();
  const [ready] = useState(() => offlineReady(staffId));
  const [lines, setLines] = useState<OfflineLineInput[]>([]);
  const [scan, setScan] = useState("");
  const [cash, setCash] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [printed, setPrinted] = useState<PosSale | null>(null);
  const [waiting, setWaiting] = useState(() => offlineQueue().length);

  const pack = ready.ok ? ready.pack : null;
  // The total to show before cash is typed: priced with exactly enough cash.
  const total = useMemo(() => {
    if (!pack || !lines.length) return null;
    const goods = lines.reduce((n, l) => n + (pack.items.find((i) => i.productId === l.productId && i.size === l.size)?.unitNet ?? 0) * l.qty, 0);
    return Math.round(goods / 100) * 100;
  }, [pack, lines]);

  if (!ready.ok || !pack) {
    return (
      <section className="w-full max-w-xl rounded-xl border border-red-300 bg-card p-6 text-sm" role="alert">
        <p className="flex items-center gap-2 font-semibold">
          <AIcon icon={WifiDisconnected01Icon} /> No connection — selling is paused.
        </p>
        <p className="mt-2 text-muted-foreground">{ready.ok ? "" : ready.reason}</p>
      </section>
    );
  }

  const find = (raw: string): OfflineItem | null => {
    const code = raw.trim().toUpperCase();
    if (!code) return null;
    return pack.items.find((i) => i.codes.includes(code)) ?? null;
  };
  function add(e: FormEvent) {
    e.preventDefault();
    const item = find(scan);
    setScan("");
    if (!item) return setError("Not in the offline price list (or not on this store's shelf). Sell it when the internet is back.");
    setError(null);
    setPrinted(null);
    setLines((cur) => {
      const i = cur.findIndex((l) => l.productId === item.productId && l.size === item.size);
      if (i < 0) return [...cur, { productId: item.productId, size: item.size, qty: 1 }];
      return cur.map((l, j) => (j === i ? { ...l, qty: Math.min(5, l.qty + 1) } : l));
    });
  }
  function complete() {
    const tendered = Math.round(Number(cash) * 100);
    try {
      const { bill, priced: p } = makeBill(pack!, lines, tendered);
      setPrinted(saleFor(pack!, bill.number, bill.at, p));
      setLines([]);
      setCash("");
      setError(null);
      setWaiting(offlineQueue().length);
      setTimeout(() => window.print(), 50);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't make the bill.");
    }
  }

  const item = (l: OfflineLineInput) => pack.items.find((i) => i.productId === l.productId && i.size === l.size)!;
  const change = total !== null && Number(cash) * 100 >= total ? Math.round(Number(cash) * 100) - total : null;
  return (
    <section className="w-full max-w-xl space-y-4 rounded-xl border border-amber-400 bg-card p-4" aria-label="Offline selling">
      <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 print:hidden">
        <p className="font-semibold">{t("Offline selling")} — cash only</p>
        <p>
          Up to {formatINR(pack.billLimit)} a bill until {new Date(pack.expiresAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}. No customers, coupons, discounts or returns. {waiting ? `${waiting} offline bill(s) will be sent when the internet is back.` : ""}
        </p>
      </div>
      <form onSubmit={add} className="flex gap-2 print:hidden">
        <AInput autoFocus aria-label="Scan a tag" placeholder={t("Scan a tag or type a code")} value={scan} onChange={(e) => setScan(e.target.value)} maxLength={64} className="font-mono" />
        <AButton type="submit" variant="outline">
          Add
        </AButton>
      </form>
      {lines.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border text-sm print:hidden">
          {lines.map((l, i) => {
            const it = item(l);
            return (
              <li key={`${l.productId}-${l.size}`} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0">
                  {it.title} · {it.size} × {l.qty}
                </span>
                <span className="flex items-center gap-2 tabular-nums">
                  {formatINR(it.unitNet * l.qty)}
                  <button type="button" aria-label={`Remove ${it.title} ${it.size}`} onClick={() => setLines((cur) => cur.filter((_, j) => j !== i))} className="text-muted-foreground hover:text-foreground">
                    <AIcon icon={Cancel01Icon} />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {total !== null ? (
        <div className="space-y-2 print:hidden">
          <p className="flex items-baseline justify-between text-lg font-semibold">
            <span>{t("Total")}</span>
            <span className="tabular-nums">{formatINR(total)}</span>
          </p>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Cash given (₹)</span>
            <AInput inputMode="numeric" value={cash} onChange={(e) => setCash(e.target.value.replace(/[^\d]/g, "").slice(0, 7))} />
          </label>
          {change !== null ? <p className="text-sm">{t("Give change")}: <b className="tabular-nums">{formatINR(change)}</b></p> : null}
          <AButton className="w-full" disabled={change === null} onClick={complete}>
            <AIcon icon={PrinterIcon} /> {t("Complete sale")} (offline)
          </AButton>
        </div>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive print:hidden" role="alert">
          {error}
        </p>
      ) : null}
      {printed ? <Receipt sale={printed} /> : null}
    </section>
  );
}

/** A bill-shaped record for printing (the server records the same numbers when it syncs). */
function saleFor(pack: OfflinePackView, number: string, at: string, p: ReturnType<typeof offlineBill>): PosSale {
  return {
    id: "offline",
    number,
    storeCode: pack.storeCode,
    deviceId: "",
    shiftId: pack.shiftId,
    cashierId: pack.staffId,
    cashierName: pack.staffName,
    key: `offline-${number}`,
    businessDate: at.slice(0, 10),
    createdAt: at,
    status: "completed",
    seller: pack.seller,
    placeOfSupply: pack.placeOfSupply,
    lines: p.lines,
    totals: p.totals,
    tenders: [{ type: "cash", amount: p.cash.amount, tendered: p.cash.tendered, change: p.cash.change }],
    offline: { packId: pack.id, madeAt: at, syncedAt: "", short: [] },
  };
}
