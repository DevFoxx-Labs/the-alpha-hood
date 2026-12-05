"use client";

import { ArrowDown01Icon, ArrowUp01Icon, PackageDeliveredIcon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useState } from "react";
import { AButton, AIcon, AInput, FormDialog } from "@/components/admin/ui";
import type { PickupView } from "@/lib/pos/collect";
import { api } from "./api";
import { useT } from "./i18n";

/**
 * POS-SALE-10 click & collect at the register (M7c). The store's queue of paid online orders to collect:
 * "To pick" → staff take the items from the shelf → **Ready** (the customer is told, the pickup time starts) →
 * customer arrives → **Hand over**: a code goes to the order's own phone, the customer reads it out → collected.
 * The counter sees a first name and a masked number only. Handing over needs a cashier or lead.
 */
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

export function CollectPanel({ canHandOver, onSessionEnd }: { canHandOver: boolean; onSessionEnd: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [orders, setOrders] = useState<PickupView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [handover, setHandover] = useState<{ order: PickupView; challengeId: string | null; maskedPhone: string; demoCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const [done, setDone] = useState<string | null>(null);

  const fail = useCallback((r: { status: number; message: string }) => (r.status === 401 ? onSessionEnd() : setError(r.message)), [onSessionEnd]);
  const load = useCallback(async () => {
    const r = await api<{ orders: PickupView[] }>("/api/pos/collect");
    if (!r.ok) return fail(r);
    setOrders(r.data.orders);
    setError(null);
  }, [fail]);
  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [open, load]);

  async function ready(o: PickupView) {
    setBusy(o.number);
    const r = await api("/api/pos/collect", "POST", { action: "ready", number: o.number });
    setBusy(null);
    if (!r.ok) return fail(r);
    void load();
  }
  async function startHandover(o: PickupView) {
    setBusy(o.number);
    setCode("");
    const r = await api<{ challengeId: string; maskedPhone: string; demoCode?: string }>("/api/pos/collect", "POST", { action: "handover", number: o.number });
    setBusy(null);
    if (!r.ok) return fail(r);
    setError(null);
    setHandover({ order: o, ...r.data });
  }
  async function verify() {
    if (!handover?.challengeId) return;
    setBusy(handover.order.number);
    const r = await api<{ number: string; invoice: string }>("/api/pos/collect", "POST", { action: "verify", number: handover.order.number, challengeId: handover.challengeId, code });
    setBusy(null);
    setCode("");
    if (!r.ok) return fail(r);
    setHandover(null);
    setDone(`${r.data.number} collected · invoice ${r.data.invoice}`);
    void load();
  }
  async function lookUp() {
    const r = await api<{ order: PickupView & { collected: boolean } }>("/api/pos/collect", "POST", { action: "find", number: find.trim().toUpperCase() });
    if (!r.ok) return fail(r);
    setError(null);
    if (r.data.order.collected) return setDone(`${r.data.order.number} was already collected.`);
    setOrders((cur) => [r.data.order, ...(cur ?? []).filter((x) => x.number !== r.data.order.number)]);
  }

  const waiting = orders?.length ?? 0;
  return (
    <section className="rounded-xl border border-border bg-card print:hidden" aria-label="Click and collect">
      <button type="button" className="flex w-full items-center justify-between p-4 text-left text-sm font-medium" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="flex items-center gap-2">
          <AIcon icon={PackageDeliveredIcon} /> {t("Click & collect")}
          {orders && waiting ? <span className="rounded-md bg-muted px-1.5 text-xs tabular-nums">{waiting}</span> : null}
        </span>
        <AIcon icon={open ? ArrowUp01Icon : ArrowDown01Icon} />
      </button>
      {open ? (
        <div className="space-y-3 border-t border-border p-4">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void lookUp();
            }}
          >
            <AInput aria-label="Order number" placeholder="Order number, e.g. AH7K2M9Q4R" maxLength={10} value={find} onChange={(e) => setFind(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, ""))} className="font-mono" />
            <AButton type="submit" variant="outline" disabled={find.length !== 10}>
              Find
            </AButton>
          </form>
          {done ? (
            <p className="text-sm text-green-700" role="status">
              {done}
            </p>
          ) : null}
          {error && !handover ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {orders === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : orders.length === 0 ? (
            <p className="text-sm text-muted-foreground">No online orders waiting at this store.</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {orders.map((o) => (
                <li key={o.number} className="space-y-1 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{o.number}</span>
                    <span className="text-muted-foreground">
                      {o.customer.firstName ?? "Customer"} · {o.customer.maskedPhone}
                    </span>
                    <span className={o.state === "ready" ? "rounded-md bg-green-100 px-1.5 text-xs text-green-800" : "rounded-md bg-amber-100 px-1.5 text-xs text-amber-900"}>{o.state === "ready" ? `Ready${o.collectBy ? ` · by ${day(o.collectBy)}` : ""}` : "To pick"}</span>
                    {o.overdue ? <span className="text-xs font-semibold text-red-600">Overdue</span> : null}
                  </div>
                  <ul className="text-muted-foreground">
                    {o.lines.map((l, i) => (
                      <li key={i}>
                        {l.title} · {l.colour} · {l.size} × {l.qty}
                      </li>
                    ))}
                  </ul>
                  <div className="flex justify-end gap-2">
                    {o.state === "to_pick" ? (
                      <AButton size="sm" variant="outline" loading={busy === o.number} onClick={() => void ready(o)}>
                        Picked — mark ready
                      </AButton>
                    ) : canHandOver ? (
                      <AButton size="sm" loading={busy === o.number} onClick={() => void startHandover(o)}>
                        Hand over
                      </AButton>
                    ) : (
                      <span className="text-xs text-muted-foreground">A cashier hands it over.</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <FormDialog open={handover !== null} onOpenChange={(o) => (o ? null : setHandover(null))} title={handover ? `Hand over ${handover.order.number}` : ""} description={handover ? `We sent a code to the order's phone ${handover.maskedPhone}. Ask the customer to read it out.` : ""} submitLabel={busy ? "Checking…" : "Collected"} onSubmit={() => void verify()}>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Code</span>
          <AInput inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="font-mono tracking-widest" />
        </label>
        {handover?.demoCode ? <p className="text-xs text-muted-foreground">Demo SMS (not on the live store): {handover.demoCode}</p> : null}
        <p className="text-xs text-muted-foreground">No code (phone lost)? Don&apos;t hand it over — ask head office.</p>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </FormDialog>
    </section>
  );
}
