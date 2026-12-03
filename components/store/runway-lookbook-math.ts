/**
 * Pure maths behind <RunwayLookbook> (components/store/runway-lookbook.tsx), kept apart so it can be unit-tested.
 * Ported unchanged from the owner's brief (docs/runway-lookbook.md, "#region queue"); the snap helpers at the end
 * replace what GSAP's ScrollTrigger did in the original, so the component needs no animation library.
 */

/**
 * Where look `i` stands relative to the position, wrapped to [-1, n-1): 0 is
 * the front, 1 to n-2 queue behind, and one look at most has walked off.
 */
export function offsetOf(i: number, pos: number, n: number): number {
  if (n <= 0) return 0;
  const d = (((i - pos + 1) % n) + n) % n;
  return d - 1;
}

export function wrapIndex(i: number, n: number): number {
  if (n <= 0) return 0;
  return ((Math.round(i) % n) + n) % n;
}

/**
 * The queue, measured off the reference: slot -1 has walked off right, 0 is
 * the front look, 1-5 wait behind. x is the centre and feet the floor line as
 * fractions of the stage; h is the figure's height and blur its softness as
 * fractions of the stage height.
 */
const SLOTS = [
  { x: 1.28, feet: 0.93, h: 0.83, blur: 0, alpha: 1 },
  { x: 0.74, feet: 0.9, h: 0.79, blur: 0, alpha: 1 },
  { x: 0.47, feet: 0.82, h: 0.58, blur: 0.0022, alpha: 1 },
  { x: 0.33, feet: 0.745, h: 0.42, blur: 0.0065, alpha: 0.95 },
  { x: 0.245, feet: 0.7, h: 0.32, blur: 0.011, alpha: 0.78 },
  { x: 0.17, feet: 0.667, h: 0.26, blur: 0.016, alpha: 0.52 },
  { x: 0.11, feet: 0.65, h: 0.22, blur: 0.021, alpha: 0.26 },
  { x: 0.07, feet: 0.64, h: 0.19, blur: 0.026, alpha: 0 },
];

/** On narrow stages the queue tucks left and the figures shrink to fit. */
const NARROW_X = [1.3, 0.64, 0.36, 0.24, 0.16, 0.1, 0.06, 0.03];

export type Pose = { x: number; y: number; scale: number; blur: number; alpha: number };

/**
 * Pose of a look `d` places behind the front, for a stage `w` x `h`. `base`
 * is the front figure's height in px, so `scale` is relative to it.
 */
export function pose(d: number, w: number, h: number, n = Infinity): Pose & { base: number } {
  const narrow = w < 0.9 * h;
  const k = narrow ? Math.min(1, w / (0.62 * h)) : 1;
  const s = Math.max(-1, Math.min(SLOTS.length - 2, d)) + 1;
  const i = Math.min(SLOTS.length - 2, Math.floor(s));
  const t = s - i;
  const a = SLOTS[i];
  const b = SLOTS[i + 1];
  const mix = (p: number, q: number) => p + (q - p) * t;
  const xs = narrow ? mix(NARROW_X[i], NARROW_X[i + 1]) : mix(a.x, b.x);
  const base = SLOTS[1].h * h * k;
  return {
    base,
    x: xs * w,
    y: mix(a.feet, b.feet) * h,
    scale: (mix(a.h, b.h) * h * k) / base,
    blur: mix(a.blur, b.blur) * h,
    // The look rejoining the back of the queue fades in rather than popping.
    alpha: mix(a.alpha, b.alpha) * Math.max(0, Math.min(1, n - 1 - d)),
  };
}

/** Card offsets down the rail: products of look 0, then look 1, and so on. */
export function railStops(counts: number[], cardH: number, gap: number): { tops: number[]; groups: number[]; total: number } {
  const tops: number[] = [];
  const groups: number[] = [];
  let y = 0;
  for (const c of counts) {
    groups.push(y);
    for (let j = 0; j < c; j++) {
      tops.push(y);
      y += cardH + gap;
    }
  }
  return { tops, groups, total: y };
}

/** How far the rail has scrolled at position `pos`, gliding between groups. */
export function railScroll(pos: number, groups: number[], total: number): number {
  const n = groups.length;
  if (!n) return 0;
  const lap = Math.floor(pos / n);
  const p = pos - lap * n;
  const i = Math.floor(p);
  const t = p - i;
  const from = groups[i];
  const to = i + 1 < n ? groups[i + 1] : total;
  return lap * total + from + (to - from) * t;
}

/** Wrap a card's offset into [-span, total - span) so the rail never runs dry. */
export function wrapOffset(y: number, total: number, span: number): number {
  if (total <= 0) return y;
  return ((((y + span) % total) + total) % total) - span;
}

/** Card steps along the section. Looping, it runs one look past the last, back to the first. */
export function spans(count: number, loop: boolean): number {
  return Math.max(0, loop ? count : count - 1);
}

/** The position for a scroll progress (0-1) after `laps` trips through the section. */
export function positionAt(progress: number, laps: number, steps: number): number {
  return (progress + laps) * steps;
}

// ── Scroll + snap (stand-in for GSAP ScrollTrigger "top top" → "bottom bottom" with snap) ──

/** Scroll progress (0-1) through the pinned stretch from `start` to `end` (page scroll offsets). */
export function progressAt(y: number, start: number, end: number): number {
  if (end <= start) return 0;
  return Math.min(1, Math.max(0, (y - start) / (end - start)));
}

/** The nearest look stop for a progress, as a progress (`snapTo: 1 / steps`). */
export function nearestSnap(progress: number, steps: number): number {
  if (steps <= 0) return 0;
  return Math.round(progress * steps) / steps;
}

/** Snap length in ms for a distance in viewport heights, kept within 0.45–1.1 s like the original. */
export function snapDuration(viewports: number): number {
  return Math.round(1000 * Math.min(1.1, Math.max(0.45, 0.45 + Math.abs(viewports) * 0.9)));
}

/** GSAP's "power2.inOut". */
export function easeInOut(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}
