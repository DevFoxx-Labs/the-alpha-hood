"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import type { Product } from "@/lib/commerce/types";
import { GarmentArt } from "./garment-art";
import { Price } from "./price";
import { SizePicker } from "./size-picker";
import { useStoreUI } from "./store-ui-provider";

/**
 * CARD-02 quick add: a bottom sheet with the size picker and Add to bag. Used by product cards and the runway
 * lookbook rail (LB-B2). The cart API prices the line on the server; this only sends the product id and size.
 */
export function QuickAddSheet({ product, open, onOpenChange }: { product: Product; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { addToBag } = useStoreUI();
  const [size, setSize] = useState<string>();
  // Opened from outside (the "+" button), so start with no size each time it opens.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSize(undefined);
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto w-full max-w-lg px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-5">
        <div className="mb-4 flex gap-3">
          <GarmentArt image={product.images[0]} className="h-20 w-[60px] shrink-0" />
          <div className="min-w-0">
            <SheetTitle className="text-[13px] font-medium normal-case tracking-normal">{product.title}</SheetTitle>
            <Price price={product.price} mrp={product.mrp} className="mt-1" />
            <SheetDescription className="sr-only">Choose a size to add to your bag</SheetDescription>
          </div>
        </div>
        <SizePicker sizes={product.sizes} value={size} onChange={setSize} />
        <Button
          className="mt-5 w-full"
          size="lg"
          disabled={!size}
          onClick={() => {
            if (!size) return;
            void addToBag(product, size);
            onOpenChange(false);
          }}
        >
          {size ? "Add to bag" : "Select a size"}
        </Button>
      </SheetContent>
    </Sheet>
  );
}
