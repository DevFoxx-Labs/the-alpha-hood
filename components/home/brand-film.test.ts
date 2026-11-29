import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FILM_IDS, getFilm } from "@/lib/brand/films";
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

  it("every built film exists on disk, is small, and has a content-hashed name", () => {
    expect(FILM_IDS).toContain("logo-intro");
    for (const id of FILM_IDS) {
      const film = getFilm(id)!;
      for (const shape of [film["16x9"], film["4x5"]]) {
        for (const f of [shape.webm, shape.mp4]) {
          expect(f.src).toMatch(/^\/brand\/film\/[a-z0-9-]+\.[0-9a-f]{10}\.(webm|mp4)$/);
          expect(statSync(join(root, "public", f.src)).size).toBe(f.bytes);
          expect(f.bytes).toBeLessThan(1_000_000);
        }
        expect(statSync(join(root, "public", shape.poster.src)).size).toBeLessThan(150_000);
      }
    }
    expect(readFileSync(join(root, "next.config.ts"), "utf8")).toMatch(/\/brand\/film\/:path\*.*immutable/);
  });

  it("is on both landing layouts, below the fold", () => {
    for (const page of [MOCK_HOMEPAGE, MOCK_DROP_HOMEPAGE]) {
      const i = page.findIndex((b) => b.type === "brand_film");
      expect(i).toBeGreaterThan(2);
      expect(getFilm((page[i] as FilmBlock).film)).not.toBeNull();
    }
  });
});
