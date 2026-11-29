import type * as React from "react";
import mark from "@/lib/brand/loader-mark.json";
import { cn } from "@/lib/utils";

/**
 * Brand loader — the wolf from the logo film: white wolf on black that glitches (jolts, RGB split, sliding slices, a
 * scan line), eyes that flare and blink, a volt light running round the tile's edge and a volt bar sweeping underneath,
 * so it reads as "working" at a glance.
 *
 * The wolf and the eyes come unchanged from the logo masters (scripts/build-loader-mark.mjs → lib/brand/loader-mark.json,
 * public/brand/loader/): the body is one cached image, only the eye paths are inline and animated. CSS only
 * (globals.css `ah-*`); with reduced motion everything stands still in its "on" state.
 *
 *  - <AlphaLoader>  waits for a page / payment / upload: role="status", fades in after 300 ms so fast loads never flash.
 *  - <AlphaMark>    the animated wolf tile on its own (decorative), e.g. beside an upload % bar.
 *  - <LoaderEyes>   the two glowing eyes on a black strip, for buttons and small inline waits.
 */

const EYE_YELLOW = "#F5C80B"; // the logo's own eye colour
const GLITCH_CYAN = "#00E5FF"; // effect only (the film's RGB split); never a UI colour

function Eyes({ viewBox = mark.viewBox, fill = EYE_YELLOW, className }: { viewBox?: string; fill?: string; className?: string }) {
  return (
    <svg viewBox={viewBox} aria-hidden="true" focusable="false" className={className}>
      <g transform={mark.transform}>
        <path fill={fill} d={mark.eyes} />
      </g>
    </svg>
  );
}

/** The white wolf on black with its eyes (no animation of its own). */
function Wolf({ size, eyes = true }: { size: number; eyes?: boolean }) {
  return (
    <>
      {/* Plain <img>: static SVG, cached immutable. Low priority: fetched at once, but no <link rel="preload">. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={mark.bodyDark.src} alt="" width={size} height={size} fetchPriority="low" decoding="async" className="absolute inset-0 size-full" />
      {eyes ? <Eyes className="absolute inset-0 size-full" /> : null}
    </>
  );
}

/** A tinted copy of the wolf's silhouette (masked by the transparent light master), for the RGB-split fringe. */
function Fringe({ colour, className }: { colour: string; className: string }) {
  const mask = `url(${mark.body.src}) center / 100% 100% no-repeat`;
  return <span className={cn("absolute inset-0 mix-blend-screen", className)} style={{ background: colour, mask, WebkitMask: mask }} />;
}

/**
 * Black tile with the white wolf, glitching like the logo film: the whole wolf jolts, cyan / volt colour fringes split
 * off its edges, two slices of it slide sideways, a volt scan line runs down the tile, and the eyes flare on every
 * glitch and blink in between. Decorative.
 */
export function AlphaMark({ size = 64, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("relative inline-block shrink-0 select-none overflow-hidden bg-black", className)}
      style={{ width: size, height: size, "--ah-glow": `${Math.max(2, Math.round(size * 0.05))}px` } as React.CSSProperties}
    >
      <span className="ah-jolt absolute inset-0">
        <Wolf size={size} eyes={false} />
        {/* Blink pivots on the eyes' centre line (y 285–325 of the 600 px mark). */}
        <span className="ah-blink absolute inset-0 origin-[50%_50.8%]">
          <Eyes className="ah-glow absolute inset-0 size-full" />
          <Eyes className="ah-eyes absolute inset-0 size-full" />
        </span>
      </span>
      {/* Light round the eyes — above the body (its black backdrop would hide it), added with `screen`. */}
      <span className="ah-aura absolute left-[14%] top-[36%] h-[30%] w-[72%] mix-blend-screen" />
      {/* RGB split. */}
      <Fringe colour={GLITCH_CYAN} className="ah-split-a" />
      <Fringe colour="var(--color-volt)" className="ah-split-b" />
      {/* Slices of the wolf that slide sideways on a glitch. */}
      <span className="ah-slice-a absolute inset-0 [clip-path:inset(22%_0_60%_0)]">
        <Wolf size={size} />
      </span>
      <span className="ah-slice-b absolute inset-0 [clip-path:inset(56%_0_30%_0)]">
        <Wolf size={size} />
      </span>
      {/* Scan line running down the tile, over and over. */}
      <span className="ah-scan absolute inset-0">
        <span className="absolute inset-x-0 top-0 h-[7%] bg-gradient-to-b from-transparent via-volt/70 to-transparent mix-blend-screen" />
      </span>
    </span>
  );
}

/** A volt light running round the tile's edge (square corners, like everything in DESIGN.md). */
function EdgeRunner() {
  return (
    <svg aria-hidden="true" focusable="false" className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
      <rect x="0" y="0" width="100" height="100" fill="none" stroke="currentColor" strokeOpacity="0.14" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <rect className="ah-run" x="0" y="0" width="100" height="100" fill="none" stroke="currentColor" strokeWidth="3" pathLength={100} strokeDasharray="22 78" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Indeterminate bar: a volt segment that sweeps across, over and over. */
function SweepBar() {
  return (
    <span aria-hidden="true" className="relative block h-[3px] w-full overflow-hidden bg-white/15">
      <span className="ah-sweep absolute inset-y-0 left-0 w-2/5 bg-volt" />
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
  /** Wolf size in px; the tile adds padding round it. */
  size?: number;
  /** Read by screen readers; shown under the wolf with `showLabel`. */
  label?: string;
  showLabel?: boolean;
  /** Fade in after 300 ms (default) so a fast load never flashes the loader. */
  delay?: boolean;
  className?: string;
}) {
  const pad = Math.max(6, Math.round(size * 0.22));
  return (
    <span role="status" aria-live="polite" className={cn("relative inline-flex flex-col items-center bg-black text-volt", delay && "ah-loader-in", className)} style={{ padding: pad, gap: Math.round(pad * 0.7) }}>
      <EdgeRunner />
      <AlphaMark size={size} />
      <span className="block" style={{ width: size }}>
        <SweepBar />
      </span>
      {showLabel ? (
        <span className="flex items-baseline whitespace-nowrap text-[11px] font-bold uppercase tracking-[0.18em] text-white">
          {label}
          <span aria-hidden="true" className="ml-0.5 inline-flex">
            <span className="ah-dot">.</span>
            <span className="ah-dot [animation-delay:200ms]">.</span>
            <span className="ah-dot [animation-delay:400ms]">.</span>
          </span>
        </span>
      ) : (
        <span className="sr-only">{label}</span>
      )}
    </span>
  );
}

/** The two wolf eyes on a black strip, glowing and blinking (in a black button the strip disappears). Decorative. */
const EYES_VIEWBOX = "186 268 230 74";

export function LoaderEyes({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("relative inline-block h-4 w-[50px] shrink-0 overflow-hidden bg-black [--ah-glow:2px]", className)}>
      <span className="ah-aura absolute inset-x-[8%] inset-y-0" />
      {/* RGB split of the eyes on every glitch. */}
      <Eyes viewBox={EYES_VIEWBOX} fill={GLITCH_CYAN} className="ah-split-a absolute inset-0 size-full mix-blend-screen" />
      <Eyes viewBox={EYES_VIEWBOX} fill="#FFFFFF" className="ah-split-b absolute inset-0 size-full mix-blend-screen" />
      <span className="ah-jolt absolute inset-0">
        <span className="ah-blink absolute inset-0">
          <Eyes viewBox={EYES_VIEWBOX} className="ah-glow absolute inset-0 size-full" />
          <Eyes viewBox={EYES_VIEWBOX} className="ah-eyes absolute inset-0 size-full" />
        </span>
      </span>
    </span>
  );
}
