"use client";

import { Cancel01Icon, Coupon01Icon, PercentIcon } from "@hugeicons/core-free-icons";
import { useState } from "react";
import { AButton, AIcon, AInput, ASelect, FormDialog } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import { DISCOUNT_REASONS, type DiscountReason } from "@/lib/pos/discounts";
import { useT } from "./i18n";

/**
 * POS-M2b on the register: a coupon (typed or scanned) and manual discounts — on one item (% / ₹ off / a lower price)
 * or on the whole bag. The screen only asks; the server prices it, checks the limits and asks for a store lead's PIN
 * when needed. Reasons come from a fixed list (exceptions report).
 */
export type AdjustmentDraft =
  | { scope: "line"; productId: string; size: string; kind: "percent" | "amount" | "price"; value: number; reason: DiscountReason }
  | { scope: "bag"; kind: "percent" | "amount"; value: number; reason: DiscountReason };

type Item = { productId: string; size: string; title: string };
const REASONS = Object.entries(DISCOUNT_REASONS).map(([value, label]) => ({ value, label }));

export function DiscountPanel({ items, coupon, couponInfo, adjustments, manualTotal, onCoupon, onAdjustments }: {
  items: Item[];
  coupon: string;
  couponInfo: { code: string; ok: boolean; discount: number; reason?: string } | null;
  adjustments: AdjustmentDraft[];
  manualTotal: number;
  onCoupon: (c: string) => void;
  onAdjustments: (a: AdjustmentDraft[]) => void;
}) {
  const t = useT();
  const [code, setCode] = useState(coupon);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("bag");
  const [kind, setKind] = useState<"percent" | "amount" | "price">("percent");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState<DiscountReason>("regular");
  const [error, setError] = useState<string | null>(null);

  function add() {
    const n = Number(value);
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(value) || !(n > 0 || (kind === "price" && n === 0))) return setError("Enter a number.");
    const v = kind === "percent" ? Math.round(n * 100) : Math.round(n) * 100; // % → basis points, ₹ → paise
    if (target === "bag") {
      if (kind === "price") return setError("A new price is set per item.");
      onAdjustments([...adjustments.filter((a) => a.scope !== "bag"), { scope: "bag", kind, value: v, reason }]);
    } else {
      const [productId, size] = target.split("::");
      onAdjustments([...adjustments.filter((a) => !(a.scope === "line" && a.productId === productId && a.size === size)), { scope: "line", productId, size, kind, value: v, reason }]);
    }
    setOpen(false);
  }

  const label = (a: AdjustmentDraft) => {
    const what = a.kind === "percent" ? `${a.value / 100}% off` : a.kind === "amount" ? `${formatINR(a.value)} off` : `new price ${formatINR(a.value)}`;
    const on = a.scope === "bag" ? "whole bag" : (items.find((i) => i.productId === a.productId && i.size === a.size)?.title ?? "item");
    return `${what} · ${on} · ${DISCOUNT_REASONS[a.reason]}`;
  };

  return (
    <div className="space-y-2">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onCoupon(code.trim().toUpperCase());
        }}
      >
        <AInput value={code} maxLength={20} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} placeholder="Coupon code" aria-label="Coupon code" className="font-mono uppercase" />
        {coupon ? (
          <AButton type="button" variant="ghost" onClick={() => (setCode(""), onCoupon(""))} aria-label="Remove the coupon">
            <AIcon icon={Cancel01Icon} />
          </AButton>
        ) : (
          <AButton type="submit" variant="outline">
            <AIcon icon={Coupon01Icon} /> Apply
          </AButton>
        )}
      </form>
      {couponInfo ? <p className={couponInfo.ok ? "text-sm text-red-600" : "text-sm text-destructive"}>{couponInfo.ok ? `${couponInfo.code}: −${formatINR(couponInfo.discount)}` : `${couponInfo.code}: ${couponInfo.reason ?? "can't be used"}`}</p> : null}

      {adjustments.length ? (
        <ul className="space-y-1 text-sm">
          {adjustments.map((a, i) => (
            <li key={i} className="flex items-center justify-between gap-2">
              <span className="min-w-0 break-words">{label(a)}</span>
              <button type="button" onClick={() => onAdjustments(adjustments.filter((_, j) => j !== i))} aria-label={`Remove discount: ${label(a)}`} className="text-muted-foreground hover:text-foreground">
                <AIcon icon={Cancel01Icon} />
              </button>
            </li>
          ))}
          {manualTotal ? <li className="text-red-600">Manual discount: −{formatINR(manualTotal)}</li> : null}
        </ul>
      ) : null}
      <AButton
        variant="ghost"
        size="sm"
        onClick={() => {
          setTarget("bag");
          setKind("percent");
          setValue("");
          setReason("regular");
          setError(null);
          setOpen(true);
        }}
      >
        <AIcon icon={PercentIcon} /> {t("Add a discount")}
      </AButton>

      <FormDialog open={open} onOpenChange={setOpen} title="Add a discount" description="Shown on the bill as a discount. Above your limit a store lead approves it when you pay." submitLabel="Add" onSubmit={add}>
        <ASelect label="On" value={target} onValueChange={(v) => (setTarget(v), v === "bag" && kind === "price" ? setKind("percent") : null)} options={[{ value: "bag", label: "The whole bag" }, ...items.map((i) => ({ value: `${i.productId}::${i.size}`, label: `${i.title} · ${i.size}` }))]} />
        <ASelect label="Type" value={kind} onValueChange={(v) => setKind(v as typeof kind)} options={[{ value: "percent", label: "% off" }, { value: "amount", label: "₹ off" }, ...(target === "bag" ? [] : [{ value: "price", label: "New price for one piece (₹)" }])]} />
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{kind === "percent" ? "Percent" : "Rupees"}</span>
          <AInput inputMode="decimal" maxLength={9} value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ""))} />
        </label>
        <ASelect label="Reason" value={reason} onValueChange={(v) => setReason(v as DiscountReason)} options={REASONS} />
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </FormDialog>
    </div>
  );
}
