import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { getImageProps } from "next/image";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { FILM_WIDE_MEDIA, type FilmShape, getFilm } from "@/lib/brand/films";
import type { HomeBlock } from "@/lib/cms/types";
import { cn } from "@/lib/utils";
import { FilmPlayer } from "./film-player";

type FilmBlock = Extract<HomeBlock, { type: "brand_film" }>;

/**
 * Brand film (web-performance §6b "video"). The server renders only the poster still, sized (no layout shift). The video
 * itself is never the LCP: <FilmPlayer> fetches it after `load`, while the film is on screen, and not for reduced motion
 * or Data-Saver unless the visitor presses play.
 *
 * - Film band (no slot): lazy still, below the fold. 16:9 from 768 px, a 4:5 centre crop on phones.
 * - Intro film (`slot: "intro"`, top of the page): the still IS the LCP image, so it is eager + fetchPriority=high.
 *
 * Versions by screen (one list drives the poster <picture>, the box shape and the player, so exactly one still and one
 * video are fetched): a 21:9 version on wide screens (FILM_WIDE_MEDIA) if the film has one, else 16:9; a 4:5 crop on
 * phones if it has one. A film without a 4:5 crop (text burned into the frame) is never cropped and never boxed in:
 * the box is always the full screen width at the film's own shape (no width or height cap).
 */
export function BrandFilm({ block }: { block: FilmBlock }) {
  const film = getFilm(block.film);
  if (!film) return null;
  const intro = block.slot === "intro";
  const ultra = film["21x9"];
  const tall = film["4x5"];
  // First match wins; the last one has no media query (the fallback).
  const versions: { media?: string; shape: FilmShape }[] = [
    ...(ultra ? [{ media: FILM_WIDE_MEDIA, shape: ultra }] : []),
    ...(tall ? [{ media: "(min-width: 768px)", shape: film["16x9"] }, { shape: tall }] : [{ shape: film["16x9"] }]),
  ];
  const common = { alt: "", sizes: "100vw", loading: intro ? ("eager" as const) : ("lazy" as const), fetchPriority: intro ? ("high" as const) : undefined };
  const stills = versions.map((v) => getImageProps({ ...common, src: v.shape.poster.src, width: (v.shape.width * 1080) / v.shape.height, height: 1080 }).props);
  const fallback = stills[stills.length - 1];

  return (
    <section aria-label={block.label} className="bg-black text-white">
      <div
        className={cn(
          "relative mx-auto w-full overflow-hidden",
          // Film with a phone crop (band): capped and cropped as before. Film without one (intro walkthrough): always the
          // full width of the screen at the film's own shape — no side bars, nothing cropped (owner, 2026-11-29).
          tall ? "aspect-[4/5] max-w-[1920px] md:aspect-video md:max-h-[85svh]" : "aspect-video",
          ultra && "film-wide:aspect-[21/9]",
        )}
      >
        {/* Decorative still (alt=""); the section carries the label. */}
        <picture>
          {versions.slice(0, -1).map((v, i) => (
            <source key={v.media} media={v.media} srcSet={stills[i].srcSet} sizes={stills[i].sizes} width={stills[i].width} height={stills[i].height} />
          ))}
          <img {...fallback} alt="" className="absolute inset-0 size-full object-cover" />
        </picture>
        <FilmPlayer sources={versions.map((v) => ({ media: v.media, webm: v.shape.webm.src, mp4: v.shape.mp4.src }))} audio={film.audio === true} />
      </div>
      {block.eyebrow || block.cta ? (
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-5 lg:px-10 lg:py-6">
          {block.eyebrow ? <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/70">{block.eyebrow}</p> : <span />}
          {block.cta ? (
            <Link
              href={block.cta.href}
              prefetch={false}
              className="inline-flex min-h-11 items-center gap-2 border border-volt px-5 text-xs font-semibold uppercase tracking-[0.08em] text-volt transition-colors hover:bg-volt hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-volt"
            >
              {block.cta.label}
              <Icon icon={ArrowRight01Icon} size={16} />
            </Link>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
