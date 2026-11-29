import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import mark from "@/lib/brand/loader-mark.json";
import { Button } from "@/components/ui/button";
import { AlphaLoader, AlphaMark, LoaderEyes } from "./alpha-loader";
import { isPageNavigation } from "./navigation-loader";

describe("AlphaLoader", () => {
  it("is a polite status with a spoken label: white wolf on black, eye light, blinking + glowing eyes", () => {
    const html = renderToStaticMarkup(h(AlphaLoader, { label: "Confirming your payment" }));
    expect(html).toMatch(/^<span role="status" aria-live="polite"/);
    expect(html).toContain('<span class="sr-only">Confirming your payment</span>');
    expect(html).toContain(`src="${mark.bodyDark.src}"`);
    for (const cls of ["ah-aura", "ah-blink", "ah-glow", "ah-eyes"]) expect(html).toContain(cls);
    expect(html).toContain("ah-loader-in"); // 300 ms delay: fast loads never flash
  });

  it("glitches like the logo film: jolt, RGB split, sliding slices, scan line", () => {
    const html = renderToStaticMarkup(h(AlphaMark, { size: 64 }));
    for (const cls of ["ah-jolt", "ah-split-a", "ah-split-b", "ah-slice-a", "ah-slice-b", "ah-scan"]) expect(html).toContain(cls);
    // The colour fringes are masked by the transparent light master, so they follow the wolf's own outline.
    expect(html).toContain(`url(${mark.body.src})`);
    const eyes = renderToStaticMarkup(h(LoaderEyes));
    for (const cls of ["ah-jolt", "ah-split-a", "ah-split-b", "ah-blink"]) expect(eyes).toContain(cls);
  });

  it("shows visible progress: a light running round the tile and a sweeping bar", () => {
    const html = renderToStaticMarkup(h(AlphaLoader, { delay: false }));
    expect(html).toContain("ah-run");
    expect(html).toContain("ah-sweep");
  });

  it("fixed size (no CLS), low-priority body image and no preload that would compete with LCP", () => {
    const html = renderToStaticMarkup(h(AlphaMark, { size: 40 }));
    expect(html).toContain("width:40px;height:40px");
    expect(html).toMatch(/<img[^>]*width="40"[^>]*height="40"[^>]*fetchPriority="low"/i);
    expect(html).not.toContain('rel="preload"');
  });

  it("can show the label and skip the delay", () => {
    const html = renderToStaticMarkup(h(AlphaLoader, { label: "Loading page", showLabel: true, delay: false }));
    expect(html).not.toContain("ah-loader-in");
    expect(html).not.toContain("sr-only");
    expect(html).toContain("Loading page");
    expect(html).toContain("ah-dot"); // animated dots after the label
  });

  it("button loading shows the wolf eyes (decorative) and keeps a spoken 'Loading'", () => {
    const eyes = renderToStaticMarkup(h(LoaderEyes));
    expect(eyes).toMatch(/^<span aria-hidden="true"/);
    const btn = renderToStaticMarkup(h(Button, { loading: true }, "Pay"));
    expect(btn).toMatch(/^<button[^>]*disabled[^>]*aria-busy="true"/);
    expect(btn).toContain("ah-blink");
    expect(btn).toContain('<span class="sr-only">Loading</span>');
  });
});

describe("no round spinners left (owner: the brand loader everywhere)", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(f) ? [p] : [];
    });
  it("no animate-spin in app/ or components/", () => {
    const root = join(__dirname, "../..");
    const hits = [...walk(join(root, "app")), ...walk(join(root, "components"))].filter((f) => readFileSync(f, "utf8").includes("animate-spin"));
    expect(hits).toEqual([]);
  });
});

describe("NavigationLoader: which clicks count as a page load", () => {
  const here = "https://store.test/men?sort=new";
  const o = "https://store.test";
  it("another page or another query on this site", () => {
    expect(isPageNavigation({ href: "/products/tee" }, here, o)).toBe(true);
    expect(isPageNavigation({ href: "/men?sort=price" }, here, o)).toBe(true);
  });
  it("not a hash jump, the same URL, a new tab, a download, another site or a non-http link", () => {
    expect(isPageNavigation({ href: "/men?sort=new#reviews" }, here, o)).toBe(false);
    expect(isPageNavigation({ href: here }, here, o)).toBe(false);
    expect(isPageNavigation({ href: "/bag", target: "_blank" }, here, o)).toBe(false);
    expect(isPageNavigation({ href: "/x.csv", hasDownload: true }, here, o)).toBe(false);
    expect(isPageNavigation({ href: "https://evil.test/men" }, here, o)).toBe(false);
    expect(isPageNavigation({ href: "mailto:help@store.test" }, here, o)).toBe(false);
  });
});
