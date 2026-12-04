"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { GarmentArt } from "@/components/store/garment-art";
import { Price } from "@/components/store/price";
import { SizePicker } from "@/components/store/size-picker";
import { useStoreUI } from "@/components/store/store-ui-provider";
import type { ResolvedLook } from "@/lib/cms/lookbook";

/**
 * LB-B3 "Add the look": every piece of the look with its own size picker, then one button adds them all. Pieces with
 * one size are chosen already; sold-out pieces are listed but can't be added. Each line goes through the cart API,
 * which prices it on the server (`addManyToBag`). Open it with `key` set to the look, so choices start empty.
 */
export function AddLookSheet({ look, open, onOpenChange, onAdded }: { look: ResolvedLook; open: boolean; onOpenChange: (open: boolean) => void; onAdded?: (count: number) => void }) {
  const { addManyToBag, cartBusy } = useStoreUI();
  const buyable = look.pieces.filter((p) => p.left > 0);
  const [sizes, setSizes] = useState<Record<string, string>>(() => Object.fromEntries(buyable.filter((p) => p.product.sizes.length === 1).map((p) => [p.id, p.product.sizes[0].label])));
  const [include, setInclude] = useState<Record<string, boolean>>(() => Object.fromEntries(buyable.map((p) => [p.id, true])));
  const chosen = buyable.filter((p) => include[p.id]);
  const ready = chosen.length > 0 && chosen.every((p) => sizes[p.id]);
  const [busy, setBusy] = useState(false);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto w-full max-w-lg overflow-y-auto px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-5">
        <SheetTitle className="text-[12px] font-bold uppercase tracking-[0.12em]">Add the look · Look {look.number}</SheetTitle>
        <SheetDescription className="mt-1 text-[12px]">{look.model ?? "Pick a size for each piece."}</SheetDescription>
        {look.bundlePercent ? (
          <p className="mt-3 bg-accent-tint px-3 py-2 text-[12px] font-semibold text-accent">
            Buy every piece of this look: {look.bundlePercent}% off each piece. Applied in your bag when all {look.pieces.length} are in it.
          </p>
        ) : null}
        <ul className="mt-4 space-y-5">
          {look.pieces.map((p) => {
            const soldOut = p.left <= 0;
            return (
              <li key={p.id} className="border-b border-line pb-5 last:border-b-0">
                <div className="mb-3 flex gap-3">
                  <GarmentArt image={p.product.images[0]} className="h-16 w-12 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{p.name}</p>
                    <Price price={p.product.price} mrp={p.product.mrp} className="mt-0.5" />
                    {soldOut ? <p className="mt-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Sold out</p> : null}
                  </div>
                  {!soldOut ? (
                    <label className="flex shrink-0 cursor-pointer items-start gap-2 text-[12px]">
                      <input type="checkbox" className="mt-0.5 size-4 accent-black" checked={!!include[p.id]} onChange={(e) => setInclude((x) => ({ ...x, [p.id]: e.target.checked }))} />
                      Add
                      <span className="sr-only">{p.name}</span>
                    </label>
                  ) : null}
                </div>
                {!soldOut && include[p.id] ? <SizePicker sizes={p.product.sizes} value={sizes[p.id]} onChange={(s) => setSizes((x) => ({ ...x, [p.id]: s }))} label={`Size · ${p.name.split(" — ")[0]}`} compact /> : null}
              </li>
            );
          })}
        </ul>
        <Button
          className="mt-5 w-full"
          size="lg"
          disabled={!ready || busy || cartBusy}
          loading={busy}
          onClick={async () => {
            if (!ready) return;
            setBusy(true);
            const r = await addManyToBag(chosen.map((p) => ({ product: p.product, size: sizes[p.id] })));
            setBusy(false);
            if (r.added) onAdded?.(r.added);
            if (!r.failed.length) onOpenChange(false);
          }}
        >
          {chosen.length === 0 ? "Choose at least one piece" : ready ? `Add ${chosen.length} ${chosen.length === 1 ? "piece" : "pieces"} to bag` : "Select a size for each piece"}
        </Button>
      </SheetContent>
    </Sheet>
  );
}
