"use client";

import { getImageProps } from "next/image";
import { useMemo, useState } from "react";
import { ProductCard } from "@/components/store/product-card";
import { QuickAddSheet } from "@/components/store/quick-add-sheet";
import { RunwayLookbook, type RunwayLook } from "@/components/store/runway-lookbook";
import { useStoreUI } from "@/components/store/store-ui-provider";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import type { LookbookBlock, ResolvedLook } from "@/lib/cms/lookbook";

/**
 * The runway lookbook as a homepage section (block `runway_lookbook`, Admin → Homepage → Runway lookbook).
 * Between other sections, so it never loops (a loop would trap the page scroll) and has no header of its own: the
 * stage pins under the store's sticky header (56 px phones / 64 px desktop) and, on phones, stops above the tab bar.
 *
 * LB-M1:
 * - B1 phones (and rail off): a "Pieces (n)" button opens a bottom sheet of the look's pieces as product cards —
 *   price, stock, wishlist and quick add, exactly like everywhere else in the store.
 * - B2 the rail's "+" opens the size sheet (one size → straight into the bag). The cart API prices it.
 * - B5 "Only N left" / "Sold out · Notify me" from real stock (sold out = no "+", the card links to the product page,
 *   where Notify me lives).
 * - C1 "Model is 6'0" · wears M" under the look number.
 * - A3 figures go through the image pipeline (AVIF / WebP, srcset) instead of the original PNG.
 */

/** A slice of the look for piece `j` of `k` when a piece has no photo: top to bottom, overlapping a little. */
export function lookCrop(j: number, k: number): { top: number; bottom: number } {
  if (k <= 1) return { top: 0, bottom: 1 };
  const step = 1 / k;
  return { top: Math.max(0, j * step - 0.06), bottom: Math.min(1, (j + 1) * step + 0.12) };
}

/** The front figure is ~80% of the stage height and about 0.45× as wide as it is tall. */
const FIGURE_SIZES = "(max-width: 720px) 60vw, 460px";

function figureSources(src: string) {
  const { props } = getImageProps({ src, alt: "", fill: true, sizes: FIGURE_SIZES, quality: 80 });
  return { src: props.src, srcSet: props.srcSet, sizes: props.sizes };
}

export function RunwayLookbookBand({ block, looks }: { block: LookbookBlock; looks: ResolvedLook[] }) {
  const { wishlist, toggleWishlist, addToBag } = useStoreUI();
  const [piecesOf, setPiecesOf] = useState<number | null>(null);
  const [quick, setQuick] = useState<{ look: number; piece: number } | null>(null);

  const items = useMemo<RunwayLook[]>(
    () =>
      looks.map((l) => ({
        ...figureSources(l.src),
        alt: l.alt,
        href: l.href,
        note: l.model,
        products: l.pieces.map((p, j) => ({
          id: p.id,
          href: p.href,
          name: p.name,
          price: p.price,
          stock: p.stock,
          soldOut: p.left <= 0,
          ...(p.image ? { src: p.image } : { crop: lookCrop(j, l.pieces.length) }),
        })),
      })),
    [looks],
  );
  if (items.length < 2) return null;

  const quickProduct = quick ? looks[quick.look]?.pieces[quick.piece]?.product : undefined;
  const sheetLook = piecesOf !== null ? looks[piecesOf] : undefined;

  return (
    // Phones: the fixed bottom tab bar (components/store/mobile-tab-bar.tsx, ~56 px + max(12 px, safe area)) would
    // cover the bottom of the stage — the look number and the Pieces button — so the stage stops above it.
    <section id={block.id} aria-label={block.title} className="[--rwl-bottom:calc(56px+max(12px,env(safe-area-inset-bottom)))] [--rwl-top:56px] lg:[--rwl-bottom:0px] lg:[--rwl-top:64px]">
      <RunwayLookbook
        looks={items}
        loop={false}
        header={false}
        stickyTop="var(--rwl-top)"
        height="calc(100svh - var(--rwl-top) - var(--rwl-bottom))"
        title={block.title}
        blurb={block.blurb}
        ctaLabel={block.ctaLabel}
        firstNumber={block.firstNumber}
        rail={block.rail}
        wishlist={wishlist}
        onWishlist={(id) => toggleWishlist(id)}
        onQuickAdd={(look, piece) => {
          const product = looks[look]?.pieces[piece]?.product;
          if (!product) return;
          // One size: straight into the bag, like the product card.
          if (product.sizes.length === 1) void addToBag(product, product.sizes[0].label);
          else setQuick({ look, piece });
        }}
        onShowPieces={setPiecesOf}
        ariaLabel={block.title}
      />

      {quickProduct ? <QuickAddSheet product={quickProduct} open={!!quick} onOpenChange={(v) => !v && setQuick(null)} /> : null}

      <Sheet open={piecesOf !== null} onOpenChange={(v) => !v && setPiecesOf(null)}>
        <SheetContent side="bottom" className="mx-auto w-full max-w-lg overflow-y-auto px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-5">
          <SheetTitle className="text-[12px] font-bold uppercase tracking-[0.12em]">
            {piecesOf !== null ? `Look ${block.firstNumber + piecesOf}` : ""} · {sheetLook?.pieces.length ?? 0} pieces
          </SheetTitle>
          <SheetDescription className="mt-1 text-[12px]">{sheetLook?.model ?? "Pick a size and add any piece to your bag."}</SheetDescription>
          <div className="mt-4 grid grid-cols-2 gap-x-2.5 gap-y-5">
            {sheetLook?.pieces.map((p, i) => (
              <ProductCard key={p.id} product={p.product} listName={`Lookbook: ${block.title}`} index={i} showSwatches={false} />
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </section>
  );
}
