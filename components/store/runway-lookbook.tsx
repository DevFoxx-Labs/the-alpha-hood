"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft01Icon, ArrowRight01Icon, Camera01Icon, FavouriteIcon, PlayCircleIcon, PlusSignIcon, Search01Icon, Share08Icon, ShoppingBag01Icon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/ui/icon";
import {
  easeInOut,
  nearestSnap,
  offsetOf,
  pose,
  positionAt,
  progressAt,
  railScroll,
  railStops,
  snapDuration,
  spans,
  wrapIndex,
  wrapOffset,
} from "./runway-lookbook-math";
import "./runway-lookbook.css";

/**
 * Runway Lookbook — a fashion-house runway page (owner's brief: docs/runway-lookbook.md). The collection's looks
 * queue up in depth across the stage, smaller, softer and paler the further back they stand. Scroll and the front
 * look walks off to the right while the whole queue steps forward, sharpening as it comes; the look number rolls
 * over and the product rail beside the stage scrolls to the pieces of the new look.
 *
 * The page scroll drives it. The stage pins while you scroll through the section, one look per stretch of scroll,
 * and letting go settles on the nearest look with a broad ease in and out. With `loop` on it runs on forever both
 * ways — so it TRAPS the page scroll: use `loop` only when the lookbook is the whole page. On the landing page,
 * between other sections, pass `loop={false}`.
 *
 * One number, the position, drives everything; frames are written straight to each figure's transform and filter.
 * Ported from the brief without GSAP: a passive scroll listener + requestAnimationFrame replace ScrollTrigger, and
 * the Web Animations API rolls the digits. Icons are Hugeicons (project rule) instead of the brief's inline SVGs.
 *
 * Looks want cut-out figures: transparent PNG or WebP, head to toe, cropped tight. Products reuse the look's own
 * image, cropped to the piece. Demo data: components/store/runway-lookbook-demo.ts (placeholders, to be replaced).
 *
 * Usage (landing page, under the sticky 64 px store header):
 *   <RunwayLookbook looks={looks} loop={false} header={false} stickyTop="64px" height="calc(100svh - 64px)" />
 */

export type RunwayProduct = {
  /** Product id: enables the wishlist heart (with `onWishlist`). */
  id?: string;
  /** Product page: the whole card links there. */
  href?: string;
  name: string;
  /** Display string, already formatted (use lib/format for real products — integer paise on the server). */
  price: string;
  /** Image for the card. Defaults to the look's own image. */
  src?: string;
  /**
   * The slice of the image to show, as fractions of its height: from `top`
   * to `bottom`, centred on `x` (a fraction of its width). Default: all of it.
   */
  crop?: { top: number; bottom: number; x?: number };
  /** Stock line under the price ("Only 2 left" = urgent red, "Sold out · Notify me" = muted). */
  stock?: { label: string; tone: "urgent" | "muted" } | null;
  /** Sold out: no quick add on the card. */
  soldOut?: boolean;
  /** Rating chip, e.g. { text: "4.6 ★ (12)", label: "Rated 4.6 out of 5 from 12 reviews" }. */
  rating?: { text: string; label: string } | null;
  /** A short claim under the name, e.g. "Hand-signed · Edition of 100". */
  badge?: string | null;
  /** Colour swatches, each linking to that colour's page (shown with 2 or more). */
  colours?: { name: string; hex: string; href: string }[];
  /** A dot on the figure for this piece, as fractions of the figure image. */
  hotspot?: { x: number; y: number } | null;
};

export type RunwayLink = string | { label: string; href?: string };

export type RunwayLook = {
  /** A cut-out figure on a transparent background. */
  src: string;
  alt?: string;
  /** "Shop the look" link; without it the button calls `onShopLook` (and is hidden when neither is set). */
  href?: string | null;
  /** Small line under the look number, e.g. "Model is 6'0" · wears M". */
  note?: string | null;
  /** Look name ("Street Uniform") and a styling note, under the look number. */
  name?: string | null;
  story?: string | null;
  /** "Buy the whole look" % shown with "Add the look" (display only; the bag prices it). */
  bundlePercent?: number | null;
  /** The look has a film: a "Watch" button calls `onWatchLook`. */
  hasFilm?: boolean;
  /** Number of customer photos of this look (a "Customer photos" button calls `onPhotosLook`). */
  photos?: number;
  /** Responsive sources for the figure (e.g. from next/image getImageProps). */
  srcSet?: string;
  sizes?: string;
  products?: RunwayProduct[];
};

export type RunwayLookbookProps = {
  looks: RunwayLook[];
  /** Height of the pinned stage. **Must be a definite length.** */
  height?: string;
  /** Sticky offset of the stage, e.g. the height of a sticky site header above it. */
  stickyTop?: string;
  /** Show the lookbook's own header (brand, tabs, utilities) and category row. Off when the page has its own. */
  header?: boolean;
  brand?: string;
  /** Header tabs: a label, or a label with an `href`. */
  tabs?: RunwayLink[];
  /** Index of the current tab. */
  activeTab?: number;
  /** The category row under the header. */
  nav?: RunwayLink[];
  /** Index of the current category, or -1 for none. */
  activeNav?: number;
  /** Called when a tab, category or header action without an `href` is pressed. */
  onNavigate?: (target: { kind: "tab" | "nav" | "login" | "search" | "wishlist" | "cart"; index?: number; label?: string }) => void;
  title?: string;
  blurb?: string;
  /** Number of the first look. */
  firstNumber?: number;
  ctaLabel?: string;
  onShopLook?: (index: number) => void;
  cartCount?: number;
  /** Product ids on the visitor's wishlist (fills the rail hearts). */
  wishlist?: ReadonlySet<string>;
  /** Called when a rail heart is pressed; without it the cards have no heart. */
  onWishlist?: (productId: string, name: string) => void;
  /** "Add the look" button on the stage (look index); hidden without it or when the look has no pieces. */
  onAddLook?: (look: number) => void;
  /** "Save look" heart on the stage (look index) and whether the look counts as saved. */
  onSaveLook?: (look: number) => void;
  isLookSaved?: (look: number) => boolean;
  /** "Customer photos (n)" button on the stage (look index), for looks with photos. */
  onPhotosLook?: (look: number) => void;
  /** "Watch" button on the stage (look index), for looks with a film. */
  onWatchLook?: (look: number) => void;
  /** "Share" button on the stage (look index). */
  onShareLook?: (look: number) => void;
  /** A rail card's link was followed (look index, piece index). */
  onPieceClick?: (look: number, piece: number) => void;
  /** A dot on the front figure was pressed (look index, piece index); without it no dots are drawn. */
  onHotspot?: (look: number, piece: number) => void;
  /** Small credit line under the blurb, e.g. "Shot by … · Mumbai". */
  credit?: string | null;
  /** Open on this look (scroll mode: the page scrolls there once, after load). */
  startAt?: number | null;
  /** Called by a rail card's "+" (look index, piece index); without it the "+" is decorative. */
  onQuickAdd?: (look: number, piece: number) => void;
  /**
   * Called by the "Pieces" button on the stage (look index). The button shows when the rail is hidden (narrow
   * stages, or `rail={false}`) and the look has pieces — so phones can still reach them (e.g. in a bottom sheet).
   */
  onShowPieces?: (look: number) => void;
  /**
   * "scroll" (default): the page scroll drives it and the stage pins. "step": a plain box of `height` stepped with
   * Previous / Next buttons and the arrow keys — for previews and places where the page must not pin.
   */
  mode?: "scroll" | "step";
  /** Show the product rail (it hides itself on narrow stages). */
  rail?: boolean;
  /** Scroll per look, as a fraction of the stage height. */
  scrollPerLook?: number;
  /**
   * Scroll on forever: past the last look the first walks in again, and up
   * past the first the last comes back. Use it as the page or a full view.
   */
  loop?: boolean;
  /** Display face for the wide capitals. Defaults to the self-hosted Lexend Zetta; `null` keeps the host font. */
  fontSrc?: string | null;
  onIndexChange?: (index: number) => void;
  ariaLabel?: string;
  className?: string;
};

/** Lexend Zetta (SIL Open Font License 1.1), weights 200-600, Basic Latin subset — extracted from the brief. */
const DEFAULT_FONT = "/fonts/lexend-zetta-basic-latin.woff2";

function subscribeReducedMotion(cb: () => void) {
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const labelOf = (l: RunwayLink) => (typeof l === "string" ? l : l.label);

/** A header link: an anchor when it has an `href`, otherwise a button. */
function NavLink({ link, current, onPress }: { link: RunwayLink; current: boolean; onPress: () => void }) {
  const href = typeof link === "string" ? undefined : link.href;
  const label = labelOf(link);
  if (href)
    return (
      <a className="rwl-lnk" href={href} aria-current={current ? "page" : undefined}>
        {label}
      </a>
    );
  return (
    <button type="button" className="rwl-lnk" aria-current={current ? "page" : undefined} onClick={onPress}>
      {label}
    </button>
  );
}

/** One digit of the look number; when it changes the new one rolls up from below. */
function Digit({ ch, reduced }: { ch: string; reduced: boolean }) {
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const first = React.useRef(true);
  React.useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reduced || !ref.current) return;
    const anim = ref.current.animate([{ transform: "translateY(105%)" }, { transform: "translateY(0)" }], {
      duration: 550,
      easing: "cubic-bezier(0.215, 0.61, 0.355, 1)", // power3.out
    });
    return () => anim.cancel();
  }, [ch, reduced]);
  return (
    <span className="rwl-dg">
      <span ref={ref}>{ch}</span>
    </span>
  );
}

/** Scroll the window without any CSS smooth-scrolling (the loop jumps must be unseen). */
function jumpTo(top: number) {
  window.scrollTo({ top, behavior: "instant" });
}

export function RunwayLookbook({
  looks,
  height = "100svh",
  stickyTop = "0px",
  header = true,
  brand = "Maison Halden",
  tabs = ["Runway", "The House", "Atelier"],
  activeTab = 0,
  nav = ["Collections", "Clothing", "Lookbook", "Beauty", "Accessories", "The Edit"],
  activeNav = 2,
  onNavigate,
  title = "Spring Summer 2026",
  blurb = "Cut close and finished by hand. Every piece in the collection is made in our own workshop, in runs small enough to keep each one exact.",
  firstNumber = 1,
  ctaLabel = "Shop the look",
  onShopLook,
  cartCount = 0,
  wishlist,
  onWishlist,
  onQuickAdd,
  onShowPieces,
  onAddLook,
  onSaveLook,
  isLookSaved,
  onShareLook,
  onWatchLook,
  onPhotosLook,
  onPieceClick,
  onHotspot,
  credit = null,
  startAt = null,
  mode = "scroll",
  rail = true,
  scrollPerLook = 0.55,
  loop = true,
  fontSrc = DEFAULT_FONT,
  onIndexChange,
  ariaLabel = "Runway lookbook",
  className = "",
}: RunwayLookbookProps) {
  const count = looks.length;
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const pinRef = React.useRef<HTMLDivElement | null>(null);
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const railRef = React.useRef<HTMLDivElement | null>(null);
  const figRefs = React.useRef<(HTMLDivElement | null)[]>([]);
  const cardRefs = React.useRef<(HTMLDivElement | null)[]>([]);
  const pos = React.useRef({ v: 0 });
  const boundsRef = React.useRef<(() => { start: number; end: number }) | null>(null);
  const startedRef = React.useRef(false);
  const size = React.useRef({ w: 1, h: 1, railH: 1 });
  const [index, setIndex] = React.useState(0);
  const [narrow, setNarrow] = React.useState(false);
  const reduced = React.useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);
  const onIndexRef = React.useRef(onIndexChange);
  React.useEffect(() => {
    onIndexRef.current = onIndexChange;
  });

  const cards = React.useMemo(() => {
    const out: { look: number; j: number; p: RunwayProduct; src: string }[] = [];
    looks.forEach((lk, look) => (lk.products ?? []).forEach((p, j) => out.push({ look, j, p, src: p.src ?? lk.src })));
    return out;
  }, [looks]);
  const counts = React.useMemo(() => looks.map((lk) => (lk.products ?? []).length), [looks]);

  const render = React.useCallback(() => {
    const { w, h, railH } = size.current;
    const p = pos.current.v;
    for (let i = 0; i < count; i++) {
      const el = figRefs.current[i];
      if (!el) continue;
      const d = offsetOf(i, p, count);
      const q = pose(d, w, h, count);
      el.style.transform = "translate3d(" + q.x.toFixed(2) + "px," + q.y.toFixed(2) + "px,0) scale(" + q.scale.toFixed(4) + ")";
      el.style.filter = q.blur > 0.15 ? "blur(" + (q.blur / q.scale).toFixed(2) + "px)" : "none";
      el.style.opacity = q.alpha.toFixed(3);
      el.style.visibility = q.alpha < 0.01 || q.x > w * 1.6 ? "hidden" : "visible";
      el.style.zIndex = String(Math.round(400 - d * 40));
    }
    // The rail glides from one look's pieces to the next.
    const cardH = Math.max(150, railH * 0.47);
    const gap = 4;
    const stops = railStops(counts, cardH, gap);
    const scroll = railScroll(p, stops.groups, stops.total);
    for (let c = 0; c < cards.length; c++) {
      const el = cardRefs.current[c];
      if (!el) continue;
      const y = wrapOffset(stops.tops[c] - scroll, stops.total, cardH + gap);
      el.style.height = cardH + "px";
      el.style.transform = "translate3d(0," + y.toFixed(2) + "px,0)";
    }
    const now = wrapIndex(p, count);
    setIndex((prev) => (prev === now ? prev : now));
  }, [count, counts, cards.length]);

  React.useEffect(() => {
    onIndexRef.current?.(index);
  }, [index]);

  // Size: the queue is laid out in fractions of the stage.
  React.useEffect(() => {
    const el = stageRef.current;
    const track = trackRef.current;
    if (!el || !track) return;
    const ro = new ResizeObserver(() => {
      setNarrow(track.clientWidth < 720);
      size.current = { w: el.clientWidth, h: el.clientHeight, railH: railRef.current?.clientHeight ?? el.clientHeight };
      const base = pose(0, el.clientWidth, el.clientHeight).base;
      for (const f of figRefs.current) {
        if (!f) continue;
        const img = f.firstElementChild as HTMLImageElement | null;
        if (img) img.style.height = base + "px";
        const shadow = f.children[1] as HTMLElement | undefined;
        if (shadow) {
          shadow.style.width = base * 0.36 + "px";
          shadow.style.height = base * 0.035 + "px";
        }
        const hit = f.children[2] as HTMLElement | undefined;
        if (hit) {
          hit.style.height = base + "px";
          hit.style.width = base * 0.3 + "px";
        }
        const spots = f.querySelector<HTMLElement>(".rwl-spots");
        if (spots) spots.style.height = base + "px";
      }
      render();
    });
    ro.observe(el);
    ro.observe(track);
    return () => ro.disconnect();
  }, [render]);

  // The page scroll walks the queue; letting go settles on the nearest look.
  const stepMode = mode === "step";
  const steps = spans(count, loop);
  React.useEffect(() => {
    const track = trackRef.current;
    const pin = pinRef.current;
    if (stepMode || !track || !pin || count < 2 || steps === 0) return;

    /**
     * The pinned stretch in page scroll offsets: from the stage sticking (at its sticky offset) until the section's end
     * pushes it up. Measured from the stage's own height, so a stage shorter than the viewport (e.g. above a phone's
     * tab bar) still maps one look to each stop.
     */
    const bounds = () => {
      const top = parseFloat(getComputedStyle(pin).top) || 0;
      const start = track.getBoundingClientRect().top + window.scrollY - top;
      const end = start + track.offsetHeight - pin.offsetHeight;
      return { start, end: Math.max(start + 1, end) };
    };
    boundsRef.current = bounds;

    let laps = 0;
    let target = 0;
    let lastY = window.scrollY;

    // Ease the position towards the target, a frame at a time, only while it is moving.
    let frame = 0;
    let last = 0;
    const step = (now: number) => {
      const dt = last ? now - last : 16;
      last = now;
      const p = pos.current.v;
      const next = reduced ? target : p + (target - p) * (1 - Math.exp(-dt / 160));
      pos.current.v = Math.abs(target - next) < 1e-4 ? target : next;
      render();
      if (pos.current.v !== target) frame = requestAnimationFrame(step);
      else frame = last = 0;
    };
    const kick = () => {
      if (frame) return;
      last = 0;
      frame = requestAnimationFrame(step);
    };

    // Snap to the nearest look once the scroll has rested (ScrollTrigger snap: delay 0.1, 0.45–1.1 s, power2.inOut).
    let snapTimer = 0;
    let snapFrame = 0;
    let snap: { from: number; to: number; t0: number; dur: number } | null = null;
    const cancelSnap = () => {
      window.clearTimeout(snapTimer);
      if (snapFrame) cancelAnimationFrame(snapFrame);
      snapFrame = 0;
      snap = null;
    };
    const runSnap = (now: number) => {
      if (!snap) return;
      const t = Math.min(1, (now - snap.t0) / snap.dur);
      jumpTo(snap.from + (snap.to - snap.from) * easeInOut(t));
      if (t < 1) snapFrame = requestAnimationFrame(runSnap);
      else {
        snapFrame = 0;
        snap = null;
      }
    };
    const scheduleSnap = () => {
      window.clearTimeout(snapTimer);
      if (reduced) return;
      snapTimer = window.setTimeout(() => {
        const { start, end } = bounds();
        const y = window.scrollY;
        if (y <= start || y >= end) return; // outside the pinned stretch: leave the page alone
        const to = start + nearestSnap((y - start) / (end - start), steps) * (end - start);
        if (Math.abs(to - y) < 2) return;
        snap = { from: y, to, t0: performance.now(), dur: snapDuration(Math.abs(to - y) / window.innerHeight) };
        snapFrame = requestAnimationFrame(runSnap);
      }, 140);
    };

    const onScroll = () => {
      const y = window.scrollY;
      const dir = Math.sign(y - lastY);
      lastY = y;
      const { start, end } = bounds();
      const progress = progressAt(y, start, end);
      // Looping: the bottom of the section looks like its top, so jump there unseen.
      if (loop && progress >= 1 && dir > 0) {
        cancelSnap();
        laps += 1;
        jumpTo(start + 1);
        lastY = window.scrollY;
        return;
      }
      target = positionAt(progress, laps, steps);
      kick();
      if (!snap) scheduleSnap();
    };

    // A wheel, touch or key from the visitor stops a snap in progress. At the very top there is no scroll left to
    // fire a scroll event, so (looping) a wheel up wraps round to the last look.
    const onWheel = (e: WheelEvent) => {
      cancelSnap();
      if (!loop || e.deltaY >= 0) return;
      const { start, end } = bounds();
      if (window.scrollY > start + 1) return;
      const r = track.getBoundingClientRect();
      const top = parseFloat(getComputedStyle(pin).top) || 0;
      if (r.top > top + 1 || r.bottom < top + pin.offsetHeight - 1) return;
      laps -= 1;
      jumpTo(end - 1);
      lastY = window.scrollY;
    };
    const onInput = () => cancelSnap();

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("touchstart", onInput, { passive: true });
    window.addEventListener("keydown", onInput);

    const b = bounds();
    target = positionAt(progressAt(window.scrollY, b.start, b.end), 0, steps);
    pos.current.v = target;
    render();

    // A share link (?look=N): scroll once to that look, without animation, after the first layout.
    let startFrame = 0;
    if (startAt !== null && startAt >= 0 && startAt < count && !startedRef.current) {
      startedRef.current = true;
      startFrame = requestAnimationFrame(() => {
        const { start, end } = bounds();
        jumpTo(start + (Math.min(startAt, steps) / steps) * (end - start));
      });
    }

    return () => {
      cancelSnap();
      if (frame) cancelAnimationFrame(frame);
      if (startFrame) cancelAnimationFrame(startFrame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchstart", onInput);
      window.removeEventListener("keydown", onInput);
      boundsRef.current = null;
    };
  }, [stepMode, count, steps, loop, reduced, render, startAt]);

  // Step mode: the position eases to the chosen look (same easing as the scroll driver), one frame at a time.
  const [stepChoice, setStepTo] = React.useState(0);
  // Fewer looks than the chosen one (a look removed in the editor): the last one.
  const stepTo = loop ? stepChoice : Math.min(stepChoice, Math.max(0, count - 1));
  React.useEffect(() => {
    if (!stepMode) return;
    let frame = 0;
    let last = 0;
    const step = (now: number) => {
      const dt = last ? now - last : 16;
      last = now;
      const p = pos.current.v;
      const next = reduced ? stepTo : p + (stepTo - p) * (1 - Math.exp(-dt / 160));
      pos.current.v = Math.abs(stepTo - next) < 1e-4 ? stepTo : next;
      render();
      if (pos.current.v !== stepTo) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [stepMode, stepTo, reduced, render]);
  const goStep = (d: -1 | 1) => setStepTo(() => (loop ? stepTo + d : Math.min(Math.max(0, count - 1), Math.max(0, stepTo + d))));
  /** LB-D5: one look back / forward — steps in step mode, scrolls the page in scroll mode. */
  const go = (d: -1 | 1) => {
    if (stepMode) return goStep(d);
    const next = loop ? (index + d + count) % count : Math.min(count - 1, Math.max(0, index + d));
    if (next !== index) bringForward(next);
  };

  /** Scroll so look `i` stands at the front. */
  const bringForward = (i: number) => {
    if (stepMode) {
      setStepTo(loop ? Math.floor(stepTo / count) * count + i : i);
      return;
    }
    const b = boundsRef.current?.();
    if (!b || !steps) return;
    let k = i;
    if (loop && i < index) k = i + count;
    const top = b.start + (Math.min(k, steps) / steps) * (b.end - b.start);
    window.scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
  };

  const number = String(firstNumber + index);
  const look = looks[index];
  return (
    <div
      ref={trackRef}
      className={"rwl-track " + className}
      data-narrow={narrow ? "" : undefined}
      style={{ height: stepMode ? height : "calc(" + height + " * " + (1 + steps * scrollPerLook) + ")" }}
      data-mode={mode}
      onKeyDown={(e) => {
        // ← / → while focus is inside the lookbook (not while typing in a field).
        if ((e.target as HTMLElement).closest("input, textarea, select")) return;
        if (e.key === "ArrowRight") go(1);
        else if (e.key === "ArrowLeft") go(-1);
        else return;
        e.preventDefault();
      }}
      role="region"
      aria-roledescription="carousel"
      aria-label={ariaLabel}
    >
      {fontSrc && (
        <style>
          {"@font-face{font-family:rwl-display;src:url(" +
            JSON.stringify(fontSrc) +
            ") format('woff2');font-weight:200 600;font-display:swap}"}
        </style>
      )}
      <div ref={pinRef} className="rwl-pin" style={{ height, top: stickyTop }}>
        {header && (
          <>
            <header className="rwl-head rwl-cap">
              <span className="rwl-brand">{brand}</span>
              <nav className="rwl-tabs" aria-label="Sections">
                {tabs.map((t, i) => (
                  <NavLink key={i} link={t} current={i === activeTab} onPress={() => onNavigate?.({ kind: "tab", index: i, label: labelOf(t) })} />
                ))}
              </nav>
              <div className="rwl-util">
                <button type="button" className="rwl-lnk rwl-login" onClick={() => onNavigate?.({ kind: "login" })}>
                  Login
                </button>
                <button type="button" className="rwl-lnk" aria-label="Search" onClick={() => onNavigate?.({ kind: "search" })}>
                  <Icon icon={Search01Icon} size={14} strokeWidth={1.3} />
                </button>
                <button type="button" className="rwl-lnk rwl-wish" aria-label="Wishlist" onClick={() => onNavigate?.({ kind: "wishlist" })}>
                  <Icon icon={FavouriteIcon} size={14} strokeWidth={1.3} />
                </button>
                <button
                  type="button"
                  className="rwl-lnk"
                  aria-label={"Cart, " + cartCount + (cartCount === 1 ? " item" : " items")}
                  onClick={() => onNavigate?.({ kind: "cart" })}
                >
                  <Icon icon={ShoppingBag01Icon} size={14} strokeWidth={1.3} />
                  <span aria-hidden="true">Cart</span>
                  {cartCount > 0 ? (
                    <span className="rwl-badge" aria-hidden="true">
                      {cartCount}
                    </span>
                  ) : (
                    <span aria-hidden="true">(0)</span>
                  )}
                </button>
              </div>
            </header>
            <nav className="rwl-nav rwl-cap" aria-label="Categories">
              {nav.map((t, i) => (
                <NavLink key={i} link={t} current={i === activeNav} onPress={() => onNavigate?.({ kind: "nav", index: i, label: labelOf(t) })} />
              ))}
            </nav>
          </>
        )}
        <div className="rwl-body">
          <div ref={stageRef} className="rwl-stage">
            <div className="rwl-copy">
              <h2 className="rwl-title rwl-cap">{title}</h2>
              {blurb && <p className="rwl-blurb">{blurb}</p>}
              {credit ? <p className="rwl-credit">{credit}</p> : null}
            </div>
            {looks.map((lk, i) => (
              <div
                key={i}
                ref={(el) => {
                  figRefs.current[i] = el;
                }}
                className="rwl-fig"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- height is set per frame from the stage size; cut-out art, not a responsive photo */}
                <img
                  src={lk.src}
                  srcSet={lk.srcSet}
                  sizes={lk.sizes}
                  alt={lk.alt ?? ""}
                  draggable={false}
                  decoding="async"
                  onLoad={(e) => {
                    // The dot layer takes the figure's own shape, so dots stay on the garment at any size.
                    const img = e.currentTarget;
                    const spots = img.parentElement?.querySelector<HTMLElement>(".rwl-spots");
                    if (spots && img.naturalHeight) spots.style.aspectRatio = img.naturalWidth + " / " + img.naturalHeight;
                  }}
                />
                <i />
                <button
                  type="button"
                  className="rwl-hit"
                  tabIndex={i === index ? -1 : 0}
                  aria-label={"Look " + (firstNumber + i) + (lk.alt ? ": " + lk.alt : "")}
                  onClick={() => bringForward(i)}
                />
                {onHotspot && lk.products?.some((p) => p.hotspot) ? (
                  <div className="rwl-spots" data-on={i === index ? "" : undefined} inert={i !== index}>
                    {lk.products.map((p, j) =>
                      p.hotspot ? (
                        <button
                          key={j}
                          type="button"
                          className="rwl-spot"
                          style={{ left: (p.hotspot.x * 100).toFixed(1) + "%", top: (p.hotspot.y * 100).toFixed(1) + "%" }}
                          aria-label={p.name + ", " + p.price}
                          onClick={() => onHotspot(i, j)}
                        >
                          <span aria-hidden="true" />
                        </button>
                      ) : null,
                    )}
                  </div>
                ) : null}
              </div>
            ))}
            <div className="rwl-foot">
              <p className="rwl-look rwl-cap" aria-hidden="true">
                <span>Look</span>
                <span className="rwl-num">
                  {number.split("").map((ch, i) => (
                    <Digit key={number.length + "-" + i} ch={ch} reduced={reduced} />
                  ))}
                </span>
              </p>
              {look?.name ? <p className="rwl-name rwl-cap">{look.name}</p> : null}
              {look?.story ? <p className="rwl-story">{look.story}</p> : null}
              <div className="rwl-actions">
                {look?.href ? (
                  <Link className="rwl-shop rwl-cap" href={look.href}>
                    {ctaLabel}
                    <span className="rwl-sr">{": look " + number}</span>
                  </Link>
                ) : onShopLook ? (
                  <button type="button" className="rwl-shop rwl-cap" onClick={() => onShopLook(index)}>
                    {ctaLabel}
                  </button>
                ) : null}
                {onAddLook && (look?.products?.some((p) => !p.soldOut) ?? false) ? (
                  <button type="button" className="rwl-shop rwl-cap" onClick={() => onAddLook(index)} aria-haspopup="dialog">
                    Add the look
                    <span className="rwl-sr">{" " + number + " to bag"}</span>
                    {look?.bundlePercent ? <span className="rwl-off">{" · " + look.bundlePercent + "% off"}</span> : null}
                  </button>
                ) : null}
                {onSaveLook && (look?.products?.length ?? 0) > 0 ? (
                  <button
                    type="button"
                    className="rwl-icon-btn"
                    aria-pressed={isLookSaved?.(index) ?? false}
                    aria-label={(isLookSaved?.(index) ? "Remove look " : "Save look ") + number + (isLookSaved?.(index) ? " from your wishlist" : " to your wishlist")}
                    onClick={() => onSaveLook(index)}
                  >
                    <Icon icon={FavouriteIcon} size={16} strokeWidth={1.5} fill={isLookSaved?.(index) ? "currentColor" : "none"} />
                  </button>
                ) : null}
                {onPhotosLook && (look?.photos ?? 0) > 0 ? (
                  <button type="button" className="rwl-icon-btn" aria-label={"Customer photos of look " + number + ", " + look!.photos} aria-haspopup="dialog" onClick={() => onPhotosLook(index)}>
                    <Icon icon={Camera01Icon} size={17} strokeWidth={1.5} />
                  </button>
                ) : null}
                {onWatchLook && look?.hasFilm ? (
                  <button type="button" className="rwl-icon-btn" aria-label={"Watch look " + number} aria-haspopup="dialog" onClick={() => onWatchLook(index)}>
                    <Icon icon={PlayCircleIcon} size={17} strokeWidth={1.5} />
                  </button>
                ) : null}
                {onShareLook ? (
                  <button type="button" className="rwl-icon-btn" aria-label={"Share look " + number} onClick={() => onShareLook(index)}>
                    <Icon icon={Share08Icon} size={16} strokeWidth={1.5} />
                  </button>
                ) : null}
                {/* Phones (and rail off): the look's pieces in a sheet. In the action row, so it wraps instead of
                    covering the text or the other buttons. */}
                {onShowPieces && (narrow || !rail) && (look?.products?.length ?? 0) > 0 ? (
                  <button type="button" className="rwl-pieces rwl-cap" onClick={() => onShowPieces(index)} aria-haspopup="dialog">
                    <Icon icon={ShoppingBag01Icon} size={14} strokeWidth={1.5} />
                    {"Pieces (" + (look?.products?.length ?? 0) + ")"}
                    <span className="rwl-sr">{" in look " + number}</span>
                  </button>
                ) : null}
              </div>
              {look?.note ? <p className="rwl-note">{look.note}</p> : null}
            </div>
            {count > 1 ? (
              <div className="rwl-steps">
                <button type="button" className="rwl-step" aria-label="Previous look" disabled={!loop && (stepMode ? stepTo : index) <= 0} onClick={() => go(-1)}>
                  <Icon icon={ArrowLeft01Icon} size={16} strokeWidth={1.5} />
                </button>
                <span className="rwl-step-n" aria-hidden="true">
                  {index + 1 + " / " + count}
                </span>
                <span className="rwl-dots" aria-hidden="true">
                  {looks.map((_, i) => (
                    <span key={i} className="rwl-dot" data-on={i === index ? "" : undefined} />
                  ))}
                </span>
                <button type="button" className="rwl-step" aria-label="Next look" disabled={!loop && (stepMode ? stepTo : index) >= count - 1} onClick={() => go(1)}>
                  <Icon icon={ArrowRight01Icon} size={16} strokeWidth={1.5} />
                </button>
              </div>
            ) : null}
          </div>
          {rail && cards.length > 0 && (
            <div ref={railRef} className="rwl-rail" aria-label={"Pieces in look " + number}>
              {cards.map((c, k) => {
                const crop = c.p.crop ?? { top: 0, bottom: 1 };
                const span = Math.max(0.05, crop.bottom - crop.top);
                return (
                  <div
                    key={k}
                    ref={(el) => {
                      cardRefs.current[k] = el;
                    }}
                    className="rwl-card"
                    data-tint={c.j % 2 === 0 ? "" : undefined}
                    aria-hidden={c.look !== index}
                    // Cards of the other looks are out of reach for keyboard and screen readers alike.
                    inert={c.look !== index}
                  >
                    {c.p.href ? (
                      <Link className="rwl-card-link" href={c.p.href} aria-label={c.p.name + ", " + c.p.price} onClick={() => onPieceClick?.(c.look, c.j)} />
                    ) : null}
                    {onWishlist && c.p.id ? (
                      <button
                        type="button"
                        className="rwl-wish-btn"
                        aria-label={(wishlist?.has(c.p.id) ? "Remove from wishlist: " : "Add to wishlist: ") + c.p.name}
                        aria-pressed={wishlist?.has(c.p.id) ?? false}
                        onClick={() => onWishlist(c.p.id!, c.p.name)}
                      >
                        <Icon icon={FavouriteIcon} size={13} strokeWidth={1.3} className="rwl-heart" fill={wishlist?.has(c.p.id) ? "currentColor" : "none"} />
                      </button>
                    ) : (
                      <span className="rwl-heart" aria-hidden="true" />
                    )}
                    <div className="rwl-pic">
                      {/* eslint-disable-next-line @next/next/no-img-element -- a crop of the look's own image (same file, cached) */}
                      <img
                        src={c.src}
                        alt=""
                        draggable={false}
                        decoding="async"
                        style={{
                          height: (100 / span).toFixed(3) + "%",
                          top: ((-crop.top / span) * 100).toFixed(3) + "%",
                          transform: "translateX(" + (-(crop.x ?? 0.5) * 100).toFixed(2) + "%)",
                        }}
                      />
                    </div>
                    <div className="rwl-meta">
                      <span className="rwl-pname rwl-cap">{c.p.name}</span>
                      <span className="rwl-price">{c.p.price}</span>
                      {c.p.badge ? <span className="rwl-claim">{c.p.badge}</span> : null}
                      {c.p.rating ? (
                        <span className="rwl-rating" aria-label={c.p.rating.label}>
                          {c.p.rating.text}
                        </span>
                      ) : null}
                      {c.p.colours && c.p.colours.length > 1 ? (
                        <span className="rwl-swatches">
                          {c.p.colours.map((col) => (
                            <Link key={col.href} href={col.href} className="rwl-swatch" style={{ background: col.hex }} aria-label={c.p.name.split(" — ")[0] + " in " + col.name} title={col.name} />
                          ))}
                        </span>
                      ) : null}
                      {c.p.stock ? (
                        <span className="rwl-stock" data-tone={c.p.stock.tone}>
                          {c.p.stock.label}
                        </span>
                      ) : null}
                      {onQuickAdd && !c.p.soldOut ? (
                        <button type="button" className="rwl-add" aria-label={"Quick add " + c.p.name} onClick={() => onQuickAdd(c.look, c.j)}>
                          <Icon icon={PlusSignIcon} size={14} strokeWidth={1.5} />
                        </button>
                      ) : !onQuickAdd ? (
                        <Icon icon={PlusSignIcon} size={12} strokeWidth={1.3} className="rwl-plus" />
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <p className="rwl-sr" aria-live="polite">
          {count ? "Look " + number + " of " + count + (look?.alt ? ": " + look.alt : "") : ""}
        </p>
      </div>
    </div>
  );
}

export default RunwayLookbook;
