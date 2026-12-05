"use client";

import { DeliveryReturn01Icon } from "@hugeicons/core-free-icons";
import { useState } from "react";
import { AButton, AIcon, AInput, ASelect, FormDialog } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import { RETURN_REASONS, type ReturnReason } from "@/lib/returns/rules";
import { api } from "./api";
import { useT } from "./i18n";

/**
 * POS-M3c on the register: an ONLINE order returned at the counter. The customer's own code → their order number →
 * what comes back (qty + fine / damaged) → reason → refund as allowed (COD: store credit unless the admin allows more).
 * The server runs the same return service as online returns; this screen only asks.
 */
type Line = { lineId: string; title: string; size: string; quantity: number; paid: number };
type Found = { order: { number: string; createdAt: string; paymentMethod: string; lines: Line[] }; eligibility: { open: boolean; reason: string | null; lines: { lineId: string; returnableQty: number; reason: string | null }[] }; refundOptions: string[] };
type Done = { number: string; amounts: { itemsValue: number; fee: number; bonus: number; payable: number }; refundTo: string | null; status: string };
const LABEL: Record<string, string> = { store_credit: "Store credit (to the customer's account)", source: "The original online payment", upi: "UPI payout (to the customer's UPI ID)", store_cash: "Cash from the drawer" };
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);

export function OnlineReturnDialog({ onSessionEnd }: { onSessionEnd: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [challenge, setChallenge] = useState<{ challengeId: string; demoCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [orderNumber, setOrderNumber] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [pick, setPick] = useState<Record<string, { qty: number; condition: "sellable" | "damaged" }>>({});
  const [reason, setReason] = useState<ReturnReason>("too_small");
  const [refundTo, setRefundTo] = useState("store_credit");
  const [upiId, setUpiId] = useState("");
  const [key, setKey] = useState(newKey);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fail = (r: { status: number; message: string }) => (r.status === 401 ? onSessionEnd() : setError(r.message));

  async function step() {
    setBusy(true);
    try {
      if (!challenge && !token) {
        const r = await api<{ challengeId: string; demoCode?: string }>("/api/pos/customer", "POST", { phone });
        if (!r.ok) return fail(r);
        setChallenge(r.data);
      } else if (!token && challenge) {
        const r = await api<{ token: string }>("/api/pos/customer/verify", "POST", { challengeId: challenge.challengeId, code });
        setCode("");
        if (!r.ok) return fail(r);
        setToken(r.data.token);
      } else if (!found) {
        const r = await api<Found>("/api/pos/online-order", "POST", { orderNumber, customer: token });
        if (!r.ok) return fail(r);
        setFound(r.data);
        setRefundTo(r.data.refundOptions[0] ?? "store_credit");
        setKey(newKey());
        if (!r.data.eligibility.open) return setError(r.data.eligibility.reason ?? "Nothing on this order can come back.");
      } else {
        const items = Object.entries(pick).filter(([, v]) => v.qty > 0).map(([lineId, v]) => ({ lineId, quantity: v.qty, condition: v.condition }));
        const r = await api<{ ret: Done }>("/api/pos/online-return", "POST", { key, orderNumber: found.order.number, customer: token, items, reason, refundTo, ...(refundTo === "upi" ? { upiId } : {}) });
        if (!r.ok) return fail(r);
        setDone(r.data.ret);
        setOpen(false);
      }
      setError(null);
    } finally {
      setBusy(false);
    }
  }

  const label = !token ? (challenge ? "Confirm code" : "Send code") : !found ? "Find the order" : "Make the return";
  return (
    <>
      <AButton
        variant="ghost"
        size="sm"
        onClick={() => {
          setPhone("");
          setChallenge(null);
          setCode("");
          setToken(null);
          setOrderNumber("");
          setFound(null);
          setPick({});
          setDone(null);
          setError(null);
          setOpen(true);
        }}
      >
        <AIcon icon={DeliveryReturn01Icon} /> {t("Online order")}
      </AButton>
      {done ? (
        <p className="text-sm print:hidden" role="status">
          Online return <b className="font-mono">{done.number}</b>: {formatINR(done.amounts.payable)}
          {done.amounts.bonus ? ` + ${formatINR(done.amounts.bonus)} bonus` : ""} — {LABEL[done.refundTo ?? ""] ?? done.refundTo}.
          {done.refundTo === "store_cash" ? " Give the cash from the drawer." : ""}
        </p>
      ) : null}
      <FormDialog open={open} onOpenChange={setOpen} title="Online order returned at the store" description="The customer confirms with a code on their own phone. Only their delivered orders can come back." submitLabel={busy ? "Please wait…" : label} onSubmit={() => void step()}>
        {!token ? (
          !challenge ? (
            <AInput inputMode="tel" maxLength={14} placeholder="Customer's mobile" aria-label="Customer's mobile number" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+]/g, ""))} />
          ) : (
            <div className="space-y-1">
              <AInput inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="font-mono" aria-label="Code from the customer's phone" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
              {challenge.demoCode ? <p className="text-xs text-muted-foreground">Demo SMS: {challenge.demoCode}</p> : null}
            </div>
          )
        ) : !found ? (
          <AInput maxLength={12} placeholder="Order number, e.g. AH1A2B3C4D" aria-label="Online order number" className="font-mono uppercase" value={orderNumber} onChange={(e) => setOrderNumber(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} />
        ) : (
          <>
            <p className="text-sm">
              Order <b className="font-mono">{found.order.number}</b> · {found.order.paymentMethod === "cod" ? "Cash on delivery" : "Paid online"}
            </p>
            <ul className="divide-y divide-border rounded-lg border border-border text-sm">
              {found.order.lines.map((l) => {
                const e = found.eligibility.lines.find((x) => x.lineId === l.lineId);
                const p = pick[l.lineId] ?? { qty: 0, condition: "sellable" as const };
                return (
                  <li key={l.lineId} className="space-y-1 p-2">
                    <p className="break-words">
                      {l.title} · {l.size} · {formatINR(l.paid)} for {l.quantity}
                    </p>
                    {e && e.returnableQty > 0 ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <AInput inputMode="numeric" className="h-8 w-16" aria-label={`Quantity coming back of ${l.title}`} value={p.qty ? String(p.qty) : ""} onChange={(ev) => setPick((x) => ({ ...x, [l.lineId]: { ...p, qty: Math.min(e.returnableQty, Number(ev.target.value.replace(/\D/g, "") || 0)) } }))} />
                        <span className="text-muted-foreground">of {e.returnableQty}</span>
                        <select className="h-8 rounded-md border border-input bg-background px-2 text-xs" aria-label={`Condition of ${l.title}`} value={p.condition} onChange={(ev) => setPick((x) => ({ ...x, [l.lineId]: { ...p, condition: ev.target.value as "sellable" | "damaged" } }))}>
                          <option value="sellable">Fine — back on the shelf</option>
                          <option value="damaged">Damaged / used — not for sale</option>
                        </select>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">{e?.reason ?? "Can't come back."}</p>
                    )}
                  </li>
                );
              })}
            </ul>
            <ASelect label="Why" value={reason} onValueChange={(v) => setReason(v as ReturnReason)} options={Object.entries(RETURN_REASONS).map(([value, label]) => ({ value, label }))} />
            <ASelect label="Refund as" value={refundTo} onValueChange={setRefundTo} options={found.refundOptions.map((value) => ({ value, label: LABEL[value] ?? value }))} />
            {refundTo === "upi" ? <AInput maxLength={100} placeholder="Customer's UPI ID, e.g. name@bank" aria-label="Customer's UPI ID" value={upiId} onChange={(e) => setUpiId(e.target.value.trim())} /> : null}
          </>
        )}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </FormDialog>
    </>
  );
}
