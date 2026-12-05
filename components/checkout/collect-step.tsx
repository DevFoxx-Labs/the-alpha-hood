"use client";

import { DeliveryTruck01Icon, Store01Icon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/ui/icon";
import { RadioCard, RadioDot, RadioGroup } from "@/components/ui/radio-group";

export interface PickupStoreView {
  code: string;
  name: string;
  city: string;
  address: string;
  available: boolean;
}

/**
 * POS-SALE-10 / M7c: "Deliver to me" or "Collect from a store". Shown only when the server offers pickup stores
 * (switch on + at least one store set up). A store is selectable only when every item is on its shelf now —
 * the server checks again when the order is placed.
 */
export function CollectChoice({ stores, value, onChange, disabled }: { stores: PickupStoreView[]; value: string | null; onChange: (code: string | null) => void; disabled: boolean }) {
  if (stores.length === 0) return null;
  const anyHere = stores.some((s) => s.available);
  return (
    <div className="mb-4 space-y-3">
      <RadioGroup value={value ? "collect" : "deliver"} onValueChange={(v) => onChange(v === "collect" ? (stores.find((s) => s.available)?.code ?? null) : null)} className="grid-cols-1 sm:grid-cols-2" aria-label="Delivery or collect">
        <RadioCard value="deliver" disabled={disabled}>
          <span className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-[14px] font-semibold">
              <Icon icon={DeliveryTruck01Icon} size={18} aria-hidden /> Deliver to me
            </span>
            <RadioDot />
          </span>
        </RadioCard>
        <RadioCard value="collect" disabled={disabled || !anyHere}>
          <span className="flex items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="flex items-center gap-2 text-[14px] font-semibold">
                <Icon icon={Store01Icon} size={18} aria-hidden /> Collect from a store · FREE
              </span>
              <span className="mt-0.5 block text-[12px] text-ink-2">{anyHere ? "Pay online now, pick up when we tell you it's ready." : "Not all items are in a store right now."}</span>
            </span>
            <RadioDot />
          </span>
        </RadioCard>
      </RadioGroup>
      {value ? (
        <RadioGroup value={value} onValueChange={(v) => onChange(v)} className="grid-cols-1 sm:grid-cols-2" aria-label="Store to collect from">
          {stores.map((s) => (
            <RadioCard key={s.code} value={s.code} disabled={disabled || !s.available}>
              <span className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-[14px] font-semibold">{s.name}</span>
                  <span className="mt-0.5 block break-words text-[12px] leading-relaxed text-ink-2">{s.address}</span>
                  <span className="mt-1 block text-[12px] font-semibold">{s.available ? "All items in stock here" : "Not all items here"}</span>
                </span>
                <RadioDot />
              </span>
            </RadioCard>
          ))}
        </RadioGroup>
      ) : null}
      {value ? <p className="text-[12px] leading-relaxed text-ink-2">We&apos;ll message you when it&apos;s ready. Bring your phone: at the counter we send a code to your number and you read it out. Not collected within the pickup time, the order is cancelled and refunded in full.</p> : null}
    </div>
  );
}
