import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

describe("RunwayLookbook queue maths", () => {
  it("offsetOf: front is 0, the one before has walked off (-1), the rest queue behind", () => {
    expect([0, 1, 2, 3, 4, 5].map((i) => offsetOf(i, 0, 6))).toEqual([0, 1, 2, 3, 4, -1]);
    expect(offsetOf(0, 1, 6)).toBe(-1);
    expect(offsetOf(1, 1, 6)).toBe(0);
    expect(offsetOf(0, 0, 0)).toBe(0);
  });

  it("wrapIndex wraps both ways", () => {
    expect(wrapIndex(6, 6)).toBe(0);
    expect(wrapIndex(-1, 6)).toBe(5);
    expect(wrapIndex(2.4, 6)).toBe(2);
  });

  it("pose: the front look stands at full scale, further back is smaller, softer and lower", () => {
    const front = pose(0, 1440, 800, 6);
    const back = pose(3, 1440, 800, 6);
    expect(front.scale).toBeCloseTo(1);
    expect(front.blur).toBe(0);
    expect(back.scale).toBeLessThan(front.scale);
    expect(back.blur).toBeGreaterThan(0);
    expect(back.y).toBeLessThan(front.y);
    expect(back.x).toBeLessThan(front.x);
  });

  it("pose: narrow stages shrink the figures to fit the width", () => {
    expect(pose(0, 360, 700).base).toBeLessThan(pose(0, 1440, 700).base);
  });

  it("pose: the look rejoining the back of the queue fades in", () => {
    expect(pose(5, 1440, 800, 6).alpha).toBe(0);
  });

  it("rail stops, scroll and wrap", () => {
    const s = railStops([2, 2, 1], 100, 4);
    expect(s.tops).toEqual([0, 104, 208, 312, 416]);
    expect(s.groups).toEqual([0, 208, 416]);
    expect(s.total).toBe(520);
    expect(railScroll(1, s.groups, s.total)).toBe(208);
    expect(railScroll(0.5, s.groups, s.total)).toBe(104);
    expect(railScroll(3, s.groups, s.total)).toBe(520);
    expect(railScroll(1, [], 0)).toBe(0);
    expect(wrapOffset(-200, 520, 104)).toBe(320);
  });

  it("spans + positionAt: looping adds one step back to the first look", () => {
    expect(spans(6, true)).toBe(6);
    expect(spans(6, false)).toBe(5);
    expect(spans(0, false)).toBe(0);
    expect(positionAt(0.5, 1, 6)).toBe(9);
  });
});

describe("RunwayLookbook scroll + snap (GSAP stand-in)", () => {
  it("progressAt clamps to 0-1 and survives an empty stretch", () => {
    expect(progressAt(-50, 0, 1000)).toBe(0);
    expect(progressAt(500, 0, 1000)).toBe(0.5);
    expect(progressAt(5000, 0, 1000)).toBe(1);
    expect(progressAt(10, 100, 100)).toBe(0);
  });

  it("nearestSnap lands on a look", () => {
    expect(nearestSnap(0.24, 5)).toBeCloseTo(0.2);
    expect(nearestSnap(0.31, 5)).toBeCloseTo(0.4);
    expect(nearestSnap(0.5, 0)).toBe(0);
  });

  it("snapDuration stays within 0.45-1.1 s and easeInOut runs 0 → 1", () => {
    expect(snapDuration(0)).toBe(450);
    expect(snapDuration(10)).toBe(1100);
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    expect(easeInOut(1)).toBe(1);
  });
});

describe("RunwayLookbook project rules", () => {
  const source = readFileSync(join(__dirname, "runway-lookbook.tsx"), "utf8");
  it("uses Hugeicons, no inline SVG icons and no animation library", () => {
    expect(source).not.toMatch(/<svg/);
    expect(source).not.toMatch(/from "gsap/);
    expect(source).toMatch(/@hugeicons\/core-free-icons/);
  });
  it("ships no base64 images or fonts in the JS bundle", () => {
    expect(source).not.toMatch(/data:(image|font)\//);
  });
});
