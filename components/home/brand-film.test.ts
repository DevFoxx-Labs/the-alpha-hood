import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FILM_IDS, FILM_WIDE_MEDIA, getFilm } from "@/lib/brand/films";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "@/lib/cms/mock-home";
import type { HomeBlock } from "@/lib/cms/types";
import { BrandFilm } from "./brand-film";

type FilmBlock = Extract<HomeBlock, { type: "brand_film" }>;
const root = process.cwd();
const block: FilmBlock = { id: "f", type: "brand_film", film: "logo-intro", label: "The Alpha Hood logo film", eyebrow: "Designed in India", cta: { label: "Our story", href: "/about" } };
const render = (b: Partial<FilmBlock> = {}) => renderToStaticMarkup(createElement(BrandFilm, { block: { ...block, ...b } }));
const player = readFileSync(join(root, "components/home/film-player.tsx"), "utf8");

describe("BrandFilm — the logo film band", () => {
  it("page load gets only a lazy poster (sized box, no video file in the HTML)", () => {
    const html = render();
    expect(html).toMatch(/<section aria-label="The Alpha Hood logo film"/);
    expect(html).toMatch(/<source media="\(min-width: 768px\)"/);
    expect(html).toMatch(/<img[^>]*loading="lazy"/);
    expect(html).toMatch(/<video[^>]*preload="none"/);
    expect(html).not.toMatch(/\.(webm|mp4)/);
    expect(html).toContain("aspect-[4/5]");
    expect(html).toContain("md:aspect-video");
  });

  it("the film waits for load + on screen, and holds for reduced motion / Data-Saver; muted, no audio", () => {
    expect(player).toMatch(/addEventListener\("load"/);
    expect(player).toContain("IntersectionObserver");
    expect(player).toContain("prefers-reduced-motion: reduce");
    expect(player).toContain("saveData");
    expect(player).toMatch(/\bmuted\b/);
    expect(player).toMatch(/aria-label=\{playing \? "Pause film" : "Play film"\}/);
  });

  it("unknown film id renders nothing; eyebrow and CTA are optional", () => {
    expect(render({ film: "nope" })).toBe("");
    expect(render({ film: "__proto__" })).toBe("");
    const bare = render({ eyebrow: "", cta: null });
    expect(bare).not.toContain("Our story");
    expect(render()).toContain('href="/about"');
  });

  it("every built film exists on disk, is small for its length, and has a content-hashed name", () => {
    expect(FILM_IDS).toEqual(expect.arrayContaining(["logo-intro", "store-walkthrough"]));
    for (const id of FILM_IDS) {
      const film = getFilm(id)!;
      expect(film.seconds).toBeGreaterThan(0);
      for (const shape of [film["16x9"], film["4x5"], film["21x9"]].filter((x) => x !== undefined)) {
        for (const f of [shape.webm, shape.mp4]) {
          expect(f.src).toMatch(/^\/brand\/film\/[a-z0-9-]+\.[0-9a-f]{10}\.(webm|mp4)$/);
          expect(statSync(join(root, "public", f.src)).size).toBe(f.bytes);
          // web-performance §6b: ~800 kbps for 720p. WebM (what most browsers pick) ≤ 800 kbps; the H.264 fallback ≤ 1 Mbps;
          // plus the soundtrack when the film has one (Opus 64 / AAC 96 kbps).
          const webm = f.src.endsWith(".webm");
          const kbps = (f.bytes * 8) / film.seconds / 1000;
          // A 21:9 version has 1.31× the pixels of 720p 16:9, so its video budget scales with them.
          const pixels = (shape.width * shape.height) / (1280 * 720);
          const budget = (webm ? 800 : 1000) * Math.max(1, pixels) + (film.audio ? (webm ? 64 : 96) : 0);
          expect(kbps, `${f.src} ${kbps.toFixed(0)} kbps`).toBeLessThan(budget);
        }
        expect(shape.height).toBeLessThanOrEqual(900);
        // Source still; next/image serves it as AVIF/WebP at the screen's width.
        expect(statSync(join(root, "public", shape.poster.src)).size).toBeLessThan(250_000 * Math.max(1, (shape.width * 9) / (shape.height * 16)));
      }
    }
    expect(readFileSync(join(root, "next.config.ts"), "utf8")).toMatch(/\/brand\/film\/:path\*.*immutable/);
  });

  it("the film band is on both landing layouts, below the fold", () => {
    for (const page of [MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE]) {
      const i = page.findIndex((b) => b.type === "brand_film" && !b.slot);
      expect(i).toBeGreaterThan(2);
      expect(getFilm((page[i] as FilmBlock).film)).not.toBeNull();
    }
  });

  it("intro film (top of page): its still is the LCP — eager, high priority, no video file in the HTML", () => {
    const html = render({ slot: "intro", film: "store-walkthrough", label: "Walk through the store" });
    expect(html).toMatch(/<img[^>]*loading="eager"/);
    expect(html).toMatch(/<img[^>]*fetchPriority="high"|<img[^>]*fetchpriority="high"/);
    expect(html).not.toMatch(/loading="lazy"/);
    expect(html).toMatch(/<video[^>]*preload="none"/);
    expect(html).not.toMatch(/\.(webm|mp4)/);
    // Captions are burned into this film: never cropped — no 4:5 crop; 16:9, and its own 21:9 master on wide screens.
    const walk = getFilm("store-walkthrough")!;
    expect(walk["4x5"]).toBeUndefined();
    expect(walk["21x9"]).toMatchObject({ width: 1680, height: 720 });
    expect(html).toContain("aspect-video");
    expect(html).not.toContain("aspect-[4/5]");
    expect(html).toContain("film-wide:aspect-[21/9]");
    // Always the full screen width: no width / height cap that would leave black bars at the sides.
    const box = html.match(/<div class="(relative mx-auto[^"]*)"/)![1];
    expect(box).not.toMatch(/max-w-|max-h-/);
    // One <picture>: the wide still for wide screens, the 16:9 still otherwise (the browser fetches exactly one).
    expect(html.match(/<source /g)).toHaveLength(1);
    expect(html).toContain(`<source media="${FILM_WIDE_MEDIA}"`);
    expect(html).toMatch(/<source[^>]*store-walkthrough-21x9-poster/);
    expect(html).toMatch(/<img[^>]*store-walkthrough-16x9-poster/);
    // The CSS variant, the <picture> and the player use the same screen rule.
    expect(readFileSync(join(root, "app/globals.css"), "utf8")).toMatch(new RegExp(`@custom-variant film-wide \\{\\s*@media ${FILM_WIDE_MEDIA.replace(/[()/]/g, "\\$&")} \\{\\s*@slot;`));
    expect(player).toContain("matchMedia(s.media)");
    // The band further down stays lazy.
    expect(render({ film: "store-walkthrough" })).toMatch(/<img[^>]*loading="lazy"/);
  });

  it("intro film is first on both layouts, and then the hero's first image is not fetched with high priority", () => {
    for (const page of [MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE]) {
      expect(page[0]).toMatchObject({ type: "brand_film", slot: "intro" });
      expect(getFilm((page[0] as FilmBlock).film)).not.toBeNull();
    }
    const blocks = readFileSync(join(root, "components/home/home-blocks.tsx"), "utf8");
    expect(blocks).toMatch(/slot === "intro"/);
    expect(blocks).toMatch(/<HeroCarousel slides=\{block\.slides\} priority=\{heroPriority\} \/>/);
    const hero = readFileSync(join(root, "components/home/hero-carousel.tsx"), "utf8");
    expect(hero).toMatch(/first=\{first && priority\}/);
  });

  it("sound: a film with a soundtrack starts muted and gets a Sound on / off button; others don't", () => {
    expect(getFilm("store-walkthrough")!.audio).toBe(true);
    expect(getFilm("logo-intro")!.audio).not.toBe(true);
    expect(readFileSync(join(root, "components/home/brand-film.tsx"), "utf8")).toContain("audio={film.audio === true}");
    // Autoplay is muted (the only kind browsers allow); unmuting happens on the visitor's tap.
    expect(player).toContain("const [muted, setMuted] = useState(true);");
    expect(player).toMatch(/aria-label=\{muted \? "Turn sound on" : "Turn sound off"\}/);
    expect(player).toContain("aria-pressed={!muted}");
    expect(player).toMatch(/\{audio \? \(/);
    expect(player).toContain("v.muted = next");
    // If the browser refuses unmuted play, it falls back to muted instead of stopping silently.
    expect(player).toContain("v.muted = true");
  });
});
