import type * as React from "react";
import mark from "@/lib/brand/loader-mark.json";
import { cn } from "@/lib/utils";

/**
 * Brand loader — the logo's wolf with its eyes blinking and glowing, like the brand film (replaces round spinners).
 *
 * The wolf and the eyes come unchanged from the logo master (scripts/build-loader-mark.mjs → lib/brand/loader-mark.json,
 * public/brand/loader/): the body is one cached image, only the two eye paths are inline and animated. Animation is
 * transform / opacity only (globals.css `ah-*`); with reduced motion the eyes stay open and glowing.
 *
 *  - <AlphaLoader>  waits for a page / payment / list: role="status", fades in after 300 ms so fast loads never flash.
 *  - <AlphaMark>    the animated wolf on its own (decorative), e.g. beside an upload % bar.
 *  - <LoaderEyes>   just the two eyes on a black strip, for buttons and small inline waits.
 */

const EYE_ORIGIN = "50% 50.8%"; // centre of the two eyes in the 600×600 mark (y 285–325)

function Eyes({ viewBox = mark.viewBox, className }: { viewBox?: string; className?: string }) {
  return (
    <svg viewBox={viewBox} aria-hidden="true" focusable="false" className={className}>
      <g transform={mark.transform}>
        <path fill="#F5C80B" d={mark.eyes} />
      </g>
    </svg>
  );
}

/** The animated wolf (decorative). `size` in px; width and height are fixed, so nothing shifts. */
export function AlphaMark({ size = 64, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("relative inline-block shrink-0 select-none", className)}
      style={{ width: size, height: size, "--ah-glow": `${Math.max(1, Math.round(size * 0.035))}px` } as React.CSSProperties}
    >
      {/* Plain <img>: static SVG, cached immutable. Low priority: fetched at once (a visible loader needs it), but
          React adds no <link rel="preload"> for it, so it never competes with the LCP image. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={mark.body.src} alt="" width={size} height={size} fetchPriority="low" decoding="async" className="absolute inset-0 size-full" />
      <span className="ah-blink absolute inset-0" style={{ transformOrigin: EYE_ORIGIN }}>
        <Eyes className="ah-glow absolute inset-0 size-full" />
        <Eyes className="absolute inset-0 size-full" />
      </span>
    </span>
  );
}

export function AlphaLoader({
  size = 72,
  label = "Loading",
  showLabel = false,
  delay = true,
  className,
}: {
  size?: number;
  /** Read by screen readers; shown under the wolf with `showLabel`. */
  label?: string;
  showLabel?: boolean;
  /** Fade in after 300 ms (default) so a fast load never flashes the loader. */
  delay?: boolean;
  className?: string;
}) {
  return (
    <span role="status" aria-live="polite" className={cn("inline-flex flex-col items-center gap-3", delay && "ah-loader-in", className)}>
      <AlphaMark size={size} />
      <span className={showLabel ? "text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-2" : "sr-only"}>{label}</span>
    </span>
  );
}

/** The two wolf eyes on a black strip (in a black button the strip disappears and only the eyes show). Decorative. */
const EYES_VIEWBOX = "186 268 230 74";

export function LoaderEyes({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("relative inline-block h-3 w-[38px] shrink-0 bg-black [--ah-glow:1px]", className)}>
      <span className="ah-blink absolute inset-0">
        <Eyes viewBox={EYES_VIEWBOX} className="ah-glow absolute inset-0 size-full" />
        <Eyes viewBox={EYES_VIEWBOX} className="absolute inset-0 size-full" />
      </span>
    </span>
  );
}
