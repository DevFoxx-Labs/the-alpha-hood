"use client";

import Image, { getImageProps } from "next/image";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useConsent } from "@/components/consent/consent-provider";
import { ProductCard } from "@/components/store/product-card";
import { QuickAddSheet } from "@/components/store/quick-add-sheet";
import { RunwayLookbook, type RunwayLook } from "@/components/store/runway-lookbook";
import { useStoreUI } from "@/components/store/store-ui-provider";
import { showMessageToast } from "@/components/store/toast";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import type { LandingLayout } from "@/lib/cms/homepage";
import { type LookbookBlock, lookIndexFromParam, type ResolvedLook } from "@/lib/cms/lookbook";
import { AddLookSheet } from "./add-look-sheet";
import { trackLookbook } from "./lookbook-track";

/**
 * The runway lookbook as a homepage section (block `runway_lookbook`, Admin → Homepage → Runway lookbook).
 * Between other sections, so it never loops (a loop would trap the page scroll) and has no header of its own: the
 * stage pins under the store's sticky header (56 px phones / 64 px desktop) and, on phones, stops above the tab bar.
 *
 * LB-M1: B1 "Pieces (n)" sheet on phones · B2 quick add from the rail · B5 stock lines · C1 model line ·
 * A3 figures through the image pipeline.
 * LB-M2:
 * - A2 the admin's crop per piece (when there is no product photo); A5 look name + styling note.
 * - B3 "Add the look": one sheet, a size per piece, one button (each line priced by the cart API).
 * - C2 rating on rail cards (enough reviews only).
 * - D1 "Share": the native share sheet or a copied link to `/look/N` (own preview image); `/?look=N` opens here.
 * - D2 "Save look": every piece of the look on (or off) the wishlist.
 * - D4 views / piece clicks / adds / shares / saves → GA4 and our own counts, only with analytics consent.
 */

/** A slice of the look for piece `j` of `k` when a piece has no photo and no admin crop: top to bottom, overlapping. */
export function lookCrop(j: number, k: number): { top: number; bottom: number } {
  if (k <= 1) return { top: 0, bottom: 1 };
  const step = 1 / k;
  return { top: Math.max(0, j * step - 0.06), bottom: Math.min(1, (j + 1) * step + 0.12) };
}

/**
 * The share link for a look: its own page `/look/N` (with a per-look preview image for WhatsApp / Instagram), whose
 * "See it on the runway" opens the homepage at `/?look=N#<section>`.
 */
export function lookShareUrl(origin: string, number: number, page?: string): string {
  // LB-D3: a library page shares its own address with the look number (it opens at that look).
  return page ? `${origin}/lookbook/${page}?look=${number}` : `${origin}/look/${number}`;
}

/** LB-A6 scroll per look (fraction of the stage height). */
const SPEED = { slow: 0.8, normal: 0.55, fast: 0.4 } as const;

/** The front figure is ~80% of the stage height and about 0.45× as wide as it is tall. */
const FIGURE_SIZES = "(max-width: 720px) 60vw, 460px";

function figureSources(src: string) {
  const { props } = getImageProps({ src, alt: "", fill: true, sizes: FIGURE_SIZES, quality: 80 });
  return { src: props.src, srcSet: props.srcSet, sizes: props.sizes };
}

const noSubscribe = () => () => {};
const subscribeMotion = (cb: () => void) => {
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};
/** `?look=` of the URL the page was opened with (null on the server and without one). */
const readLookParam = () => new URLSearchParams(window.location.search).get("look");

/**
 * `layout`: the homepage layout, or `lb-<slug>` on a library page (LB-D3) — used for look counts and share links.
 * `stickyTop` / `height` default to the homepage (under the store header, above the phone tab bar).
 */
export function RunwayLookbookBand({ block, looks, layout }: { block: LookbookBlock; looks: ResolvedLook[]; layout: LandingLayout | `lb-${string}` }) {
  const page = layout.startsWith("lb-") ? layout.slice(3) : undefined;
  const { wishlist, toggleWishlist, setWishlisted, addToBag } = useStoreUI();
  const router = useRouter();
  const theme = block.theme ?? { stage: "light", font: "lexend", speed: "normal" };
  const { allowed } = useConsent();
  const analytics = allowed("analytics");
  const [piecesOf, setPiecesOf] = useState<number | null>(null);
  const [lookOf, setLookOf] = useState<number | null>(null);
  const [quick, setQuick] = useState<{ look: number; piece: number } | null>(null);
  // LB-D6: the look whose film is open.
  const [filmOf, setFilmOf] = useState<number | null>(null);
  // LB-C4: the look whose customer photos are open.
  const [photosOf, setPhotosOf] = useState<number | null>(null);
  const reduceMotion = useSyncExternalStore(subscribeMotion, () => window.matchMedia("(prefers-reduced-motion: reduce)").matches, () => true);
  const param = useSyncExternalStore(noSubscribe, readLookParam, () => null);
  const startAt = lookIndexFromParam(param, block.firstNumber, looks.length);

  const count = (look: number, kind: Parameters<typeof trackLookbook>[3]) => {
    const l = looks[look];
    if (l) trackLookbook(layout, l.number, l.key, kind, analytics);
  };

  // D4 "view": each look counted once per page view, when it comes to the front.
  const seen = useRef(new Set<number>());
  const [front, setFront] = useState(0);
  useEffect(() => {
    if (seen.current.has(front)) return;
    seen.current.add(front);
    const l = looks[front];
    if (l) trackLookbook(layout, l.number, l.key, "view", analytics);
  }, [front, looks, layout, analytics]);

  const items = useMemo<RunwayLook[]>(
    () =>
      looks.map((l) => ({
        ...figureSources(l.src),
        alt: l.alt,
        href: l.href,
        note: l.model,
        name: l.name,
        story: l.story,
        bundlePercent: l.bundlePercent,
        hasFilm: !!l.film,
        photos: l.ugc.length,
        products: l.pieces.map((p, j) => ({
          id: p.id,
          href: p.href,
          name: p.name,
          price: p.price,
          stock: p.stock,
          soldOut: p.left <= 0,
          rating: p.rating,
          badge: p.badge,
          colours: p.colours,
          hotspot: p.hotspot,
          ...(p.image ? { src: p.image } : { crop: p.crop ?? lookCrop(j, l.pieces.length) }),
        })),
      })),
    [looks],
  );
  if (items.length < 2) return null;

  const quickProduct = quick ? looks[quick.look]?.pieces[quick.piece]?.product : undefined;
  const sheetLook = piecesOf !== null ? looks[piecesOf] : undefined;
  const filmLook = filmOf !== null ? looks[filmOf] : undefined;
  const photosLook = photosOf !== null ? looks[photosOf] : undefined;
  const addLook = lookOf !== null ? looks[lookOf] : undefined;
  const saved = (i: number) => {
    const ids = looks[i]?.pieces.map((p) => p.id) ?? [];
    return ids.length > 0 && ids.every((id) => wishlist.has(id));
  };

  const share = async (i: number) => {
    const look = looks[i];
    if (!look) return;
    const url = lookShareUrl(window.location.origin, look.number, page);
    const title = `${block.title} · Look ${look.number}${look.name ? ` — ${look.name}` : ""}`;
    count(i, "share");
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      showMessageToast("Link copied");
    } catch (e) {
      // The visitor closed the share sheet: nothing to say.
      if (e instanceof DOMException && e.name === "AbortError") return;
      showMessageToast("Couldn't share this look. Copy the address from your browser instead.");
    }
  };

  return (
    // Phones: the fixed bottom tab bar (components/store/mobile-tab-bar.tsx, ~56 px + max(12 px, safe area)) would
    // cover the bottom of the stage — the look number and the Pieces button — so the stage stops above it.
    <section
      id={block.id}
      aria-label={block.title}
      className={cn(
        "[--rwl-bottom:calc(56px+max(12px,env(safe-area-inset-bottom)))] [--rwl-top:56px] lg:[--rwl-bottom:0px] lg:[--rwl-top:64px]",
        theme.stage === "dark" && "rwl-theme-dark on-dark",
        theme.font === "anton" && "rwl-font-anton",
      )}
    >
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
        credit={block.credit ?? null}
        fontSrc={theme.font === "anton" ? null : undefined}
        scrollPerLook={SPEED[theme.speed]}
        startAt={startAt}
        onIndexChange={setFront}
        wishlist={wishlist}
        onWishlist={(id) => toggleWishlist(id)}
        onQuickAdd={(look, piece) => {
          const product = looks[look]?.pieces[piece]?.product;
          if (!product) return;
          count(look, "add");
          // One size: straight into the bag, like the product card.
          if (product.sizes.length === 1) void addToBag(product, product.sizes[0].label);
          else setQuick({ look, piece });
        }}
        onPieceClick={(look) => count(look, "piece")}
        onHotspot={(look, piece) => {
          const p = looks[look]?.pieces[piece];
          if (!p) return;
          count(look, "piece");
          // Sold out → the product page (Notify me lives there); one size → straight into the bag; else pick a size.
          if (p.left <= 0) router.push(p.href);
          else if (p.product.sizes.length === 1) void addToBag(p.product, p.product.sizes[0].label);
          else setQuick({ look, piece });
        }}
        onShowPieces={setPiecesOf}
        onAddLook={setLookOf}
        isLookSaved={saved}
        onSaveLook={(i) => {
          const ids = looks[i]?.pieces.map((p) => p.id) ?? [];
          const on = !saved(i);
          setWishlisted(ids, on);
          if (on) count(i, "save");
          showMessageToast(on ? `Look ${looks[i].number} saved to your wishlist` : `Look ${looks[i].number} removed from your wishlist`);
        }}
        onShareLook={(i) => void share(i)}
        onWatchLook={setFilmOf}
        onPhotosLook={setPhotosOf}
        ariaLabel={block.title}
      />

      <Sheet open={photosLook !== undefined} onOpenChange={(v) => !v && setPhotosOf(null)}>
        <SheetContent side="bottom" className="mx-auto w-full max-w-lg overflow-y-auto px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-5">
          <SheetTitle className="text-[12px] font-bold uppercase tracking-[0.12em]">Worn by the pack · Look {photosLook?.number}</SheetTitle>
          <SheetDescription className="mt-1 text-[12px]">Photos our customers chose to share, wearing pieces from this look.</SheetDescription>
          <ul className="mt-4 grid grid-cols-2 gap-2.5">
            {photosLook?.ugc.map((p) => (
              <li key={p.id}>
                <div className="relative aspect-[4/5] overflow-hidden bg-soft">
                  <Image src={p.photo} alt={p.caption ? `${p.name}: ${p.caption}` : `Photo by ${p.name}`} fill sizes="(max-width: 512px) 50vw, 250px" className="object-cover" unoptimized />
                </div>
                <p className="mt-1.5 text-[12px] font-semibold">{p.name}</p>
                {p.caption ? <p className="text-[12px] leading-snug text-ink-2">{p.caption}</p> : null}
              </li>
            ))}
          </ul>
        </SheetContent>
      </Sheet>

      <Sheet open={filmLook !== undefined} onOpenChange={(v) => !v && setFilmOf(null)}>
        <SheetContent side="bottom" className="mx-auto w-full max-w-md bg-black px-0 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 text-white">
          <SheetTitle className="px-4 text-[12px] font-bold uppercase tracking-[0.12em] text-white">
            {filmLook ? `Look ${filmLook.number}${filmLook.name ? ` · ${filmLook.name}` : ""}` : ""}
          </SheetTitle>
          <SheetDescription className="sr-only">A short film of this look</SheetDescription>
          {filmLook?.film ? (
            // Loaded only now (the visitor asked for it). Muted with controls; no autoplay for reduced motion.
            <video
              key={filmLook.film.mp4}
              className="mt-3 block max-h-[70dvh] w-full bg-black object-contain"
              style={{ aspectRatio: `${filmLook.film.width} / ${filmLook.film.height}` }}
              poster={filmLook.film.poster}
              controls
              muted
              playsInline
              loop
              preload="none"
              autoPlay={!reduceMotion}
            >
              <source src={filmLook.film.webm} type="video/webm" />
              <source src={filmLook.film.mp4} type="video/mp4" />
            </video>
          ) : null}
        </SheetContent>
      </Sheet>

      {quickProduct ? <QuickAddSheet product={quickProduct} open={!!quick} onOpenChange={(v) => !v && setQuick(null)} /> : null}

      {addLook ? <AddLookSheet key={addLook.number} look={addLook} open={lookOf !== null} onOpenChange={(v) => !v && setLookOf(null)} onAdded={() => lookOf !== null && count(lookOf, "add")} /> : null}

      <Sheet open={piecesOf !== null} onOpenChange={(v) => !v && setPiecesOf(null)}>
        <SheetContent side="bottom" className="mx-auto w-full max-w-lg overflow-y-auto px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-5">
          <SheetTitle className="text-[12px] font-bold uppercase tracking-[0.12em]">
            {sheetLook ? `Look ${sheetLook.number}` : ""}
            {sheetLook?.name ? ` · ${sheetLook.name}` : ""} · {sheetLook?.pieces.length ?? 0} pieces
          </SheetTitle>
          <SheetDescription className="mt-1 text-[12px]">{sheetLook?.model ?? "Pick a size and add any piece to your bag."}</SheetDescription>
          {sheetLook?.pieces.some((p) => p.left > 0) ? (
            <Button
              variant="outline"
              className="mt-4 w-full"
              onClick={() => {
                const i = piecesOf;
                setPiecesOf(null);
                setLookOf(i);
              }}
            >
              Add the whole look
            </Button>
          ) : null}
          <div className="mt-4 grid grid-cols-2 gap-x-2.5 gap-y-5">
            {sheetLook?.pieces.map((p, i) => (
              <div key={p.id} onClickCapture={(e) => (e.target as HTMLElement).closest("a[href]") && piecesOf !== null && count(piecesOf, "piece")}>
                <ProductCard product={p.product} listName={`Lookbook: ${block.title}`} index={i} showSwatches={false} />
              </div>
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </section>
  );
}
