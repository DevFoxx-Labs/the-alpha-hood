import { randomBytes } from "node:crypto";
import { getFilm } from "@/lib/brand/films";
import { MASCOT, MASCOT_HERO } from "@/lib/brand/mascot";
import { ValidationError } from "@/lib/http/guard";
import { asObject, cleanText, rejectUnknownFields } from "@/lib/validation";
import type { NavLink } from "./mock";
import { MOCK_DROP_HOMEPAGE, MOCK_HOMEPAGE } from "./mock-home";
import { LOOK_BUNDLE_DEFAULT_PERCENT, LOOK_BUNDLE_MAX_PERCENT } from "./lookbook-bundle";
import type { Device, FigureLook, HeroSlide, HomeBlock } from "./types";

/**
 * Admin → Homepage (own backend): the hero carousel, the campaign band and the SEO block. Stored in the catalogue
 * documents (`homepage`, one versioned JSON document on every engine); a part that was never saved uses the
 * built-in content (lib/cms/mock-home.ts). The other homepage blocks are not editable here yet.
 *
 * Security: everything is validated on the server — plain text with lengths (React escapes it on output), links
 * are same-site paths only (no `javascript:`, no other hosts, no `//`), images are either a photo uploaded to our
 * own media store (`/api/media/med_…`, checked to exist) or one of the built-in brand images (allow-list). Nothing
 * here is ever fetched from a URL an admin typed.
 */
export const HOMEPAGE_LIMITS = { slides: 6, headlineLines: 3, seoGroups: 3, seoLinks: 24, seoParagraphs: 3, ambassadorProducts: 4, limitedProducts: 3, editionMax: 100_000, spotlights: 6, spotlightDetails: 5, points: 4, tapeWords: 8, tapeWordLength: 32, lookBundleMax: LOOK_BUNDLE_MAX_PERCENT, lookBundleDefault: LOOK_BUNDLE_DEFAULT_PERCENT, lookbookLooks: 8, lookbookPieces: 4, lookbookFirstNumber: 999 } as const;

export interface StoredHeroSlide {
  id: string;
  /** Off = kept in the editor but not shown. */
  enabled: boolean;
  kicker: string;
  headline: string[];
  subline: string;
  cta: { label: string; href: string };
  textTone: "volt" | "white";
  /** `/api/media/med_…` or a built-in image path; null = the placeholder drawing on `fill`. */
  desktopImage: string | null;
  mobileImage: string | null;
  alt: string;
  /** Background colour behind the image / drawing (#rrggbb). */
  fill: string;
  startsAt?: string;
  endsAt?: string;
  /** Omit for both. */
  devices?: Device[];
}

export interface StoredCampaign {
  enabled: boolean;
  kicker: string;
  headline: string[];
  text: string;
  cta: { label: string; href: string };
  image: string;
  alt: string;
  /** Panel colour so the image edge disappears; null = none. */
  bg: string | null;
}

export interface StoredSeo {
  heading: string;
  groups: { title: string; links: NavLink[] }[];
  text: string[];
}

export interface StoredAmbassador {
  enabled: boolean;
  eyebrow: string;
  line1: string;
  line2: string;
  text: string;
  ambassadorName: string;
  cta: { label: string; href: string };
  desktopImage: string;
  mobileImage: string;
  alt: string;
  productIds: string[];
}

export interface StoredLimited {
  enabled: boolean;
  eyebrow: string;
  line1: string;
  line2: string;
  text: string;
  cta: { label: string; href: string };
  editionSize: number | null;
  cutoutImage: string;
  cutoutAlt: string;
  sceneImage: string;
  /** Uploaded signature PNG; null / missing = none. */
  signatureImage?: string | null;
  productIds: string[];
}

export interface StoredSpotlight {
  lead: string;
  title: string;
  productId: string;
  details: string[];
  signedBy: string | null;
  editionSize: number | null;
  reverse: boolean;
}

export interface StoredPoints {
  title: string;
  points: { title: string; text: string }[];
}

/** Brand film band (`brand_film`): which built film plays and the line + button under it. */
export interface StoredFilm {
  enabled: boolean;
  /** Id in lib/brand/films.json (built by scripts/build-brand-film.py) — never a URL. */
  film: string;
  /** Name of the band for screen readers. */
  label: string;
  eyebrow: string;
  cta: { label: string; href: string } | null;
}

/** Crossed word tapes under the hero (`marquee`). Colour below and link source stay as the layout defines them. */
export interface StoredMarquee {
  enabled: boolean;
  front: string[];
  back: string[];
  /** Add the live links to the front tape (full store: categories; drop: its pieces + pieces left). */
  liveLinks: boolean;
}

/** Runway lookbook (`runway_lookbook`): one cut-out per look and the pieces its rail shows. */
export interface StoredLookbookLook {
  /** Cut-out figure: `/api/media/med_…` or a built-in lookbook image. */
  image: string;
  alt: string;
  /** Rail pieces for this look (≤ 4), in order. */
  productIds: string[];
  /** "Shop the look" link on this store; null = the first piece's page. */
  href: string | null;
  /** LB-C1: "Model is 6'0" · wears M"; absent / null = not shown. */
  model?: { height: string; size: string } | null;
  /** LB-A5: look name, e.g. "Street Uniform"; empty / absent = none. */
  name?: string;
  /** LB-A5: styling note under the name; empty / absent = none. */
  story?: string;
  /** LB-A2: which slice of the look a piece's card shows (keyed by product id; only picked pieces). */
  crops?: Record<string, LookbookCrop>;
  /** LB-B7: a tappable dot on the figure per piece, as fractions of the figure (keyed by product id). */
  hotspots?: Record<string, LookbookHotspot>;
  /** LB-B4: this look's own "buy the whole look" %; absent / null = the lookbook's default. 0 = none for this look. */
  bundlePercent?: number | null;
  /** LB-D6: a short film of this look — an id in lib/brand/films.json (built by scripts/build-brand-film.py), never a URL. */
  film?: string;
  /**
   * A stable id for this look (10 lower-case letters / digits), so its counts survive reordering. Given on the first
   * save and kept after; looks saved before it existed get a fixed one from their place (`lookKey`).
   */
  key?: string;
}

/** A point on the figure: `x` across, `y` down, both fractions 0–1 of the cut-out image. */
export interface LookbookHotspot {
  x: number;
  y: number;
}

/** LB-A6: how the stage looks and moves. */
export interface LookbookTheme {
  /** Stage colours: light (store white) or dark (black stage, white type). */
  stage: "light" | "dark";
  /** Display face for the wide capitals: Lexend Zetta (from the brief) or the store's Anton. */
  font: "lexend" | "anton";
  /** Scroll per look: slow = longer scroll per look. */
  speed: "slow" | "normal" | "fast";
}

/** A slice of the look image as fractions: `top`–`bottom` of its height, centred on `x` of its width. */
export interface LookbookCrop {
  top: number;
  bottom: number;
  x: number;
}

export interface StoredLookbook {
  enabled: boolean;
  title: string;
  blurb: string;
  ctaLabel: string;
  firstNumber: number;
  rail: boolean;
  railImage: "product" | "look";
  looks: StoredLookbookLook[];
  /** LB-A7: shown from / until (ISO); absent = always. */
  startsAt?: string;
  endsAt?: string;
  /** LB-A7: absent = phones and desktop. */
  devices?: Device[];
  /** LB-C5: shoot credit under the blurb, e.g. "Shot by … · Mumbai"; empty / absent = none. */
  credit?: string;
  /** LB-A6: absent = light, Lexend Zetta, normal speed. */
  theme?: LookbookTheme;
  /** LB-A8: id of the homepage section the lookbook follows; absent = its built-in place. */
  after?: string;
  /** LB-B4: "buy the whole look" discount; absent = off. Also needs LOOKBOOK_BUNDLES_ENABLED=true (kill switch). */
  bundle?: { enabled: boolean; defaultPercent: number };
  /**
   * LB-D3: homepage only — show this published library lookbook (its slug) instead of the looks saved here. The
   * homepage keeps its own on/off, place, devices and schedule. Absent / not published = the looks saved here.
   */
  source?: string;
  /**
   * LB-C4: show customers' own #WearTheHood photos of each look's pieces (only approved posts the customer chose to
   * publish). Absent / false = off.
   */
  ugc?: boolean;
}

export type LandingLayout = "store" | "drop";

/** The "Exclusive drop" landing page's own parts (hero and SEO differ from the full store's). */
export interface StoredDrop {
  hero?: StoredHeroSlide[];
  seo?: StoredSeo;
  spotlights?: StoredSpotlight[];
  points?: StoredPoints;
  film?: StoredFilm;
  /** Drop's intro film at the top. */
  intro?: StoredFilm;
  marquee?: StoredMarquee;
  /** Drop's runway lookbook. */
  lookbook?: StoredLookbook;
}

export interface HomepageContent {
  /** Which landing page the store shows. Absent = "store" (the full catalogue page). */
  layout?: LandingLayout;
  /** Parts used only by the "Exclusive drop" layout. */
  drop?: StoredDrop;
  hero?: StoredHeroSlide[];
  campaign?: StoredCampaign;
  seo?: StoredSeo;
  /** Brand-ambassador exclusives band. */
  ambassador?: StoredAmbassador;
  /** Limited-edition drop (pinned finale). */
  limited?: StoredLimited;
  /** Full store's film band. */
  film?: StoredFilm;
  /** Full store's intro film at the very top (`brand_film` with `slot: "intro"`). */
  intro?: StoredFilm;
  /** Full store's word tapes under the hero. */
  marquee?: StoredMarquee;
  /** Full store's runway lookbook. */
  lookbook?: StoredLookbook;
}

// ── Images ─────────────────────────────────────────────────────────────────────────────────────────

const MEDIA_RE = /^\/api\/media\/(med_[a-f0-9]{32})$/;
/** Built-in brand images an admin may pick (everything under /public/mascot that the store already ships). */
export const BUILTIN_IMAGES: readonly string[] = [
  ...Object.values(MASCOT_HERO).flatMap((h) => [h.desktop, h.mobile]),
  ...Object.values(MASCOT).map((m) => m.src),
];
const BUILTIN = new Set(BUILTIN_IMAGES);
/** Built-in cut-out looks for the runway lookbook (PLACEHOLDERS from docs/runway-lookbook.md, to be replaced). */
export const LOOKBOOK_IMAGES: readonly string[] = [1, 2, 3, 4, 5, 6].map((n) => `/demo/lookbook/look-${n}.webp`);
const LOOKBOOK_BUILTIN = new Set(LOOKBOOK_IMAGES);
const builtinBg = new Map<string, string | null>(Object.values(MASCOT).map((m) => [m.src, m.bg]));

/** Media ids used by the content (to check they exist before saving). */
export function mediaIdsOf(c: HomepageContent): string[] {
  const paths = [
    ...(c.hero ?? []).flatMap((s) => [s.desktopImage, s.mobileImage]),
    ...(c.drop?.hero ?? []).flatMap((s) => [s.desktopImage, s.mobileImage]),
    c.campaign?.image ?? null,
    c.ambassador?.desktopImage ?? null,
    c.ambassador?.mobileImage ?? null,
    c.limited?.cutoutImage ?? null,
    c.limited?.sceneImage ?? null,
    ...(c.lookbook?.looks ?? []).map((l) => l.image),
    ...(c.drop?.lookbook?.looks ?? []).map((l) => l.image),
  ];
  return paths.map((p) => (p ? MEDIA_RE.exec(p)?.[1] : undefined)).filter((x): x is string => !!x);
}

/** Media ids used as lookbook figures (both layouts) — checked to be real cut-outs before saving (LB-A3). */
export function lookbookMediaIdsOf(c: HomepageContent): string[] {
  return [...(c.lookbook?.looks ?? []), ...(c.drop?.lookbook?.looks ?? [])].map((l) => MEDIA_RE.exec(l.image)?.[1]).filter((x): x is string => !!x);
}

function imagePath(v: unknown, where: string, nullable: true): string | null;
function imagePath(v: unknown, where: string, nullable: false): string;
function imagePath(v: unknown, where: string, nullable: boolean): string | null {
  if ((v === null || v === undefined || v === "") && nullable) return null;
  if (typeof v === "string" && (MEDIA_RE.test(v) || BUILTIN.has(v))) return v;
  throw new ValidationError(`${where}: choose an uploaded photo or one of the built-in images.`);
}

// ── Field validators ────────────────────────────────────────────────────────────────────────────────

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
/** Same-site path: starts with one "/", no "//" or "\" tricks, plain URL characters only. */
export const INTERNAL_HREF_RE = /^\/(?![/\\])[A-Za-z0-9/_\-?=&.%+#~]{0,200}$/;
const ID_RE = /^[a-z0-9-]{1,40}$/;

const text = (v: unknown, where: string, min: number, max: number) => (v === undefined || v === null ? (min ? cleanText("", where, { min, max }) : "") : cleanText(v, where, { min, max }));

function href(v: unknown, where: string): string {
  if (typeof v !== "string" || !INTERNAL_HREF_RE.test(v.trim())) throw new ValidationError(`${where}: use a link on this store that starts with “/”, e.g. /collections/new-in.`);
  return v.trim();
}

function cta(v: unknown, where: string) {
  const o = asObject(v);
  rejectUnknownFields(o, ["label", "href"]);
  return { label: text(o.label, `${where} button text`, 2, 30), href: href(o.href, `${where} button link`) };
}

function lines(v: unknown, where: string, max: number): string[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > HOMEPAGE_LIMITS.headlineLines) throw new ValidationError(`${where}: 1–${HOMEPAGE_LIMITS.headlineLines} headline lines.`);
  return v.map((l, i) => text(l, `${where} headline line ${i + 1}`, 1, max));
}

function isoOrUndefined(v: unknown, where: string): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw new ValidationError(`${where}: enter a valid date and time.`);
  return new Date(v).toISOString();
}

// ── Parse (admin save) ──────────────────────────────────────────────────────────────────────────────

export function parseHeroSlides(raw: unknown): StoredHeroSlide[] {
  if (!Array.isArray(raw) || raw.length > HOMEPAGE_LIMITS.slides) throw new ValidationError(`The hero holds at most ${HOMEPAGE_LIMITS.slides} slides.`);
  const seen = new Set<string>();
  const slides = raw.map((r, i) => {
    const where = `Slide ${i + 1}`;
    const o = asObject(r);
    rejectUnknownFields(o, ["id", "enabled", "kicker", "headline", "subline", "cta", "textTone", "desktopImage", "mobileImage", "alt", "fill", "startsAt", "endsAt", "devices"]);
    const id = typeof o.id === "string" && ID_RE.test(o.id) ? o.id : `slide-${i + 1}`;
    if (seen.has(id)) throw new ValidationError(`${where}: two slides share the id “${id}”.`);
    seen.add(id);
    const desktopImage = imagePath(o.desktopImage, `${where} desktop image`, true);
    const mobileImage = imagePath(o.mobileImage, `${where} mobile image`, true);
    const alt = text(o.alt, `${where} image description`, desktopImage || mobileImage ? 4 : 0, 140);
    if (o.fill !== undefined && (typeof o.fill !== "string" || !HEX_RE.test(o.fill))) throw new ValidationError(`${where}: pick a background colour.`);
    if (o.textTone !== "volt" && o.textTone !== "white") throw new ValidationError(`${where}: pick the headline colour.`);
    const startsAt = isoOrUndefined(o.startsAt, `${where} start`);
    const endsAt = isoOrUndefined(o.endsAt, `${where} end`);
    if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) throw new ValidationError(`${where}: the end must be after the start.`);
    let devices: Device[] | undefined;
    if (o.devices !== undefined && o.devices !== null) {
      if (!Array.isArray(o.devices) || o.devices.length < 1 || o.devices.some((d) => d !== "mobile" && d !== "desktop")) throw new ValidationError(`${where}: show on mobile, desktop or both.`);
      devices = o.devices.length === 2 ? undefined : (o.devices as Device[]);
    }
    return {
      id,
      enabled: o.enabled !== false,
      kicker: text(o.kicker, `${where} small line`, 0, 60),
      headline: lines(o.headline, where, 24),
      subline: text(o.subline, `${where} text`, 0, 160),
      cta: cta(o.cta, where),
      textTone: o.textTone,
      desktopImage,
      mobileImage,
      alt,
      fill: typeof o.fill === "string" ? o.fill.toLowerCase() : "#0a0a0a",
      ...(startsAt ? { startsAt } : {}),
      ...(endsAt ? { endsAt } : {}),
      ...(devices ? { devices } : {}),
    } satisfies StoredHeroSlide;
  });
  if (slides.length > 0 && !slides.some((s) => s.enabled)) throw new ValidationError("Switch on at least one slide, or remove them all to use the built-in slides.");
  return slides;
}

export function parseCampaign(raw: unknown): StoredCampaign {
  const o = asObject(raw);
  rejectUnknownFields(o, ["enabled", "kicker", "headline", "text", "cta", "image", "alt", "bg"]);
  const image = imagePath(o.image, "Campaign image", false);
  if (o.bg !== null && o.bg !== undefined && (typeof o.bg !== "string" || !HEX_RE.test(o.bg))) throw new ValidationError("Campaign: pick a panel colour or none.");
  return {
    enabled: o.enabled !== false,
    kicker: text(o.kicker, "Campaign small line", 0, 40),
    headline: lines(o.headline, "Campaign", 28),
    text: text(o.text, "Campaign text", 0, 240),
    cta: cta(o.cta, "Campaign"),
    image,
    alt: text(o.alt, "Campaign image description", 4, 140),
    bg: typeof o.bg === "string" ? o.bg.toLowerCase() : null,
  };
}

export function parseSeo(raw: unknown): StoredSeo {
  const o = asObject(raw);
  rejectUnknownFields(o, ["heading", "groups", "text"]);
  if (!Array.isArray(o.groups) || o.groups.length > HOMEPAGE_LIMITS.seoGroups) throw new ValidationError(`The SEO block holds at most ${HOMEPAGE_LIMITS.seoGroups} link groups.`);
  if (!Array.isArray(o.text) || o.text.length > HOMEPAGE_LIMITS.seoParagraphs) throw new ValidationError(`The SEO block holds at most ${HOMEPAGE_LIMITS.seoParagraphs} paragraphs.`);
  return {
    heading: text(o.heading, "SEO heading", 4, 80),
    groups: o.groups.map((g, i) => {
      const go = asObject(g);
      rejectUnknownFields(go, ["title", "links"]);
      const title = text(go.title, `Link group ${i + 1} title`, 2, 40);
      if (!Array.isArray(go.links) || go.links.length < 1 || go.links.length > HOMEPAGE_LIMITS.seoLinks) throw new ValidationError(`${title}: 1–${HOMEPAGE_LIMITS.seoLinks} links.`);
      return {
        title,
        links: go.links.map((l, j) => {
          const lo = asObject(l);
          rejectUnknownFields(lo, ["label", "href"]);
          return { label: text(lo.label, `${title} link ${j + 1} text`, 2, 40), href: href(lo.href, `${title} link ${j + 1}`) };
        }),
      };
    }),
    text: o.text.map((p, i) => text(p, `SEO paragraph ${i + 1}`, 20, 600)),
  };
}

const PRODUCT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
function productIds(v: unknown, where: string, max: number): string[] {
  if (!Array.isArray(v) || v.length > max) throw new ValidationError(`${where}: pick up to ${max} products.`);
  const seen = new Set<string>();
  for (const id of v) {
    if (typeof id !== "string" || !PRODUCT_ID_RE.test(id)) throw new ValidationError(`${where}: a picked product is invalid. Pick it again.`);
    if (seen.has(id)) throw new ValidationError(`${where}: a product is picked twice.`);
    seen.add(id);
  }
  return v as string[];
}

/** One giant display line (fits the full width at the size the band uses). */
const bigLine = (v: unknown, where: string) => text(v, where, 2, 16);

export function parseAmbassador(raw: unknown): StoredAmbassador {
  const o = asObject(raw);
  rejectUnknownFields(o, ["enabled", "eyebrow", "line1", "line2", "text", "ambassadorName", "cta", "desktopImage", "mobileImage", "alt", "productIds"]);
  return {
    enabled: o.enabled !== false,
    eyebrow: text(o.eyebrow, "Ambassador small line", 0, 50),
    line1: bigLine(o.line1, "Ambassador headline line 1"),
    line2: bigLine(o.line2, "Ambassador headline line 2"),
    text: text(o.text, "Ambassador text", 0, 240),
    ambassadorName: text(o.ambassadorName, "Ambassador name", 2, 40),
    cta: cta(o.cta, "Ambassador"),
    desktopImage: imagePath(o.desktopImage, "Ambassador desktop image", false),
    mobileImage: imagePath(o.mobileImage, "Ambassador mobile image", false),
    alt: text(o.alt, "Ambassador image description", 4, 140),
    productIds: productIds(o.productIds ?? [], "Ambassador products", HOMEPAGE_LIMITS.ambassadorProducts),
  };
}

export function parseLimited(raw: unknown): StoredLimited {
  const o = asObject(raw);
  rejectUnknownFields(o, ["enabled", "eyebrow", "line1", "line2", "text", "cta", "editionSize", "cutoutImage", "cutoutAlt", "sceneImage", "signatureImage", "productIds"]);
  let editionSize: number | null = null;
  if (o.editionSize !== null && o.editionSize !== undefined && o.editionSize !== "") {
    if (typeof o.editionSize !== "number" || !Number.isSafeInteger(o.editionSize) || o.editionSize < 1 || o.editionSize > HOMEPAGE_LIMITS.editionMax) throw new ValidationError(`Limited edition: pieces must be a whole number from 1 to ${HOMEPAGE_LIMITS.editionMax}.`);
    editionSize = o.editionSize;
  }
  return {
    enabled: o.enabled !== false,
    eyebrow: text(o.eyebrow, "Limited edition small line", 0, 50),
    line1: bigLine(o.line1, "Limited edition headline line 1"),
    line2: bigLine(o.line2, "Limited edition headline line 2"),
    text: text(o.text, "Limited edition text", 0, 240),
    cta: cta(o.cta, "Limited edition"),
    editionSize,
    cutoutImage: imagePath(o.cutoutImage, "Limited edition cut-out", false),
    cutoutAlt: text(o.cutoutAlt, "Limited edition cut-out description", 4, 140),
    sceneImage: imagePath(o.sceneImage, "Limited edition scene", false),
    signatureImage: imagePath(o.signatureImage, "Limited edition signature", true),
    productIds: productIds(o.productIds ?? [], "Limited edition products", HOMEPAGE_LIMITS.limitedProducts),
  };
}

/** Product ids the content points at (checked against the catalogue before saving). */
export const productIdsOf = (c: HomepageContent) => [
  ...(c.ambassador?.productIds ?? []),
  ...(c.limited?.productIds ?? []),
  ...(c.drop?.spotlights ?? []).map((s) => s.productId),
  ...(c.lookbook?.looks ?? []).flatMap((l) => l.productIds),
  ...(c.drop?.lookbook?.looks ?? []).flatMap((l) => l.productIds),
];

export function parseSpotlights(raw: unknown): StoredSpotlight[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > HOMEPAGE_LIMITS.spotlights) throw new ValidationError(`The drop shows 1–${HOMEPAGE_LIMITS.spotlights} product spotlights.`);
  const seen = new Set<string>();
  return raw.map((r, i) => {
    const where = `Spotlight ${i + 1}`;
    const o = asObject(r);
    rejectUnknownFields(o, ["lead", "title", "productId", "details", "signedBy", "editionSize", "reverse"]);
    const [productId] = productIds([o.productId], where, 1);
    if (seen.has(productId)) throw new ValidationError(`${where}: this product already has a spotlight.`);
    seen.add(productId);
    if (!Array.isArray(o.details) || o.details.length > HOMEPAGE_LIMITS.spotlightDetails) throw new ValidationError(`${where}: up to ${HOMEPAGE_LIMITS.spotlightDetails} detail lines.`);
    let editionSize: number | null = null;
    if (o.editionSize !== null && o.editionSize !== undefined && o.editionSize !== "") {
      if (typeof o.editionSize !== "number" || !Number.isSafeInteger(o.editionSize) || o.editionSize < 1 || o.editionSize > HOMEPAGE_LIMITS.editionMax) throw new ValidationError(`${where}: pieces must be a whole number from 1 to ${HOMEPAGE_LIMITS.editionMax}.`);
      editionSize = o.editionSize;
    }
    const signed = o.signedBy === null || o.signedBy === undefined || o.signedBy === "" ? null : text(o.signedBy, `${where} signed by`, 2, 40);
    return {
      lead: text(o.lead, `${where} small line`, 0, 30),
      title: text(o.title, `${where} title`, 2, 40),
      productId,
      details: o.details.map((d, j) => text(d, `${where} detail ${j + 1}`, 2, 80)),
      signedBy: signed,
      editionSize,
      reverse: o.reverse === true,
    };
  });
}

export function parsePoints(raw: unknown): StoredPoints {
  const o = asObject(raw);
  rejectUnknownFields(o, ["title", "points"]);
  if (!Array.isArray(o.points) || o.points.length < 1 || o.points.length > HOMEPAGE_LIMITS.points) throw new ValidationError(`"Why it's exclusive": 1–${HOMEPAGE_LIMITS.points} points.`);
  return {
    title: text(o.title, "“Why it's exclusive” title", 2, 50),
    points: o.points.map((p, i) => {
      const po = asObject(p);
      rejectUnknownFields(po, ["title", "text"]);
      return { title: text(po.title, `Point ${i + 1} title`, 2, 30), text: text(po.text, `Point ${i + 1} text`, 4, 160) };
    }),
  };
}

export function parseFilm(raw: unknown, where = "Film band"): StoredFilm {
  const o = asObject(raw);
  rejectUnknownFields(o, ["enabled", "film", "label", "eyebrow", "cta"]);
  // An id from the built films only (allow-list, own-property lookup) — never a URL or a path.
  if (typeof o.film !== "string" || !getFilm(o.film)) throw new ValidationError(`${where}: choose one of the films.`);
  return {
    enabled: o.enabled !== false,
    film: o.film,
    label: text(o.label, `${where} description`, 4, 80),
    eyebrow: text(o.eyebrow, `${where} small line`, 0, 80),
    cta: o.cta === null || o.cta === undefined ? null : cta(o.cta, where),
  };
}

/** Anton is self-hosted with the basic Latin subset: words outside it would fall back to another font. */
const TAPE_WORD_RE = /^[A-Za-z0-9 '’\-&,.!]+$/;
function tapeWords(v: unknown, where: string): string[] {
  const { tapeWords: max, tapeWordLength: len } = HOMEPAGE_LIMITS;
  if (!Array.isArray(v) || v.length < 1 || v.length > max) throw new ValidationError(`${where}: 1–${max} words or phrases.`);
  return v.map((w, i) => {
    const word = text(w, `${where} ${i + 1}`, 2, len);
    if (!TAPE_WORD_RE.test(word)) throw new ValidationError(`${where} ${i + 1}: use English letters, numbers, spaces and ' - & , . ! only.`);
    return word;
  });
}

export function parseMarquee(raw: unknown, where = "Word tapes"): StoredMarquee {
  const o = asObject(raw);
  rejectUnknownFields(o, ["enabled", "front", "back", "liveLinks"]);
  return {
    enabled: o.enabled !== false,
    front: tapeWords(o.front, `${where}: yellow tape`),
    back: tapeWords(o.back, `${where}: black tape`),
    liveLinks: o.liveLinks !== false,
  };
}

/** LB-C1 model line: both parts or neither. Height like 6'0" / 183 cm / 5 ft 11 in; size like M, XL, 32, 32x34. */
const MODEL_HEIGHT_RE = /^[0-9][0-9 '"’”.,a-zA-Z]{0,15}$/;
const MODEL_SIZE_RE = /^[A-Za-z0-9 ./-]{1,10}$/;
function lookModel(v: unknown, where: string): { height: string; size: string } | null {
  if (v === null || v === undefined) return null;
  const o = asObject(v);
  rejectUnknownFields(o, ["height", "size"]);
  const height = typeof o.height === "string" ? o.height.trim() : "";
  const size = typeof o.size === "string" ? o.size.trim() : "";
  if (!height && !size) return null;
  if (!MODEL_HEIGHT_RE.test(height)) throw new ValidationError(`${where}: model height like 6'0" or 183 cm.`);
  if (!MODEL_SIZE_RE.test(size)) throw new ValidationError(`${where}: the size the model wears, like M or 32.`);
  return { height, size };
}

/** LB-A2: fractions 0–1, at least a tenth of the height; keys must be pieces of the look. */
const MIN_CROP = 0.1;
function lookCrops(v: unknown, pieces: string[], where: string): Record<string, LookbookCrop> | undefined {
  if (v === null || v === undefined) return undefined;
  const o = asObject(v);
  // Built with Object.fromEntries (own data properties), so a key like "__proto__" can't change a prototype.
  const out: [string, LookbookCrop][] = [];
  for (const [id, raw] of Object.entries(o)) {
    if (!pieces.includes(id)) throw new ValidationError(`${where}: a crop belongs to a piece that isn't in this look.`);
    const c = asObject(raw);
    rejectUnknownFields(c, ["top", "bottom", "x"]);
    const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1 ? Math.round(x * 1000) / 1000 : null);
    const top = n(c.top), bottom = n(c.bottom), x = c.x === undefined ? 0.5 : n(c.x);
    if (top === null || bottom === null || x === null || bottom - top < MIN_CROP) throw new ValidationError(`${where}: each crop needs a top above its bottom (at least 10% of the look).`);
    out.push([id, { top, bottom, x }]);
  }
  return out.length ? Object.fromEntries(out) : undefined;
}

/** LB-B7: fractions 0–1, keys must be pieces of the look (built without prototype keys, like crops). */
function lookHotspots(v: unknown, pieces: string[], where: string): Record<string, LookbookHotspot> | undefined {
  if (v === null || v === undefined) return undefined;
  const o = asObject(v);
  const out: [string, LookbookHotspot][] = [];
  for (const [id, raw] of Object.entries(o)) {
    if (!pieces.includes(id)) throw new ValidationError(`${where}: a hotspot belongs to a piece that isn't in this look.`);
    const h = asObject(raw);
    rejectUnknownFields(h, ["x", "y"]);
    const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1 ? Math.round(x * 1000) / 1000 : null);
    const x = n(h.x), y = n(h.y);
    if (x === null || y === null) throw new ValidationError(`${where}: each hotspot needs a position on the figure.`);
    out.push([id, { x, y }]);
  }
  return out.length ? Object.fromEntries(out) : undefined;
}

/** LB-A6: each part from a fixed list; absent = the defaults. */
function lookbookTheme(v: unknown, where: string): LookbookTheme | undefined {
  if (v === null || v === undefined) return undefined;
  const o = asObject(v);
  rejectUnknownFields(o, ["stage", "font", "speed"]);
  const stage = o.stage ?? "light", font = o.font ?? "lexend", speed = o.speed ?? "normal";
  if ((stage !== "light" && stage !== "dark") || (font !== "lexend" && font !== "anton") || (speed !== "slow" && speed !== "normal" && speed !== "fast")) throw new ValidationError(`${where}: choose the stage colours, font and speed from the lists.`);
  return stage === "light" && font === "lexend" && speed === "normal" ? undefined : { stage, font, speed };
}

/** LB-B4: a whole-number % from 0 to the cap in code (LOOK_BUNDLE_MAX_PERCENT) — never a client-chosen amount. */
function bundlePercent(v: unknown, where: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > LOOK_BUNDLE_MAX_PERCENT) throw new ValidationError(`${where}: a whole number from 0 to ${LOOK_BUNDLE_MAX_PERCENT}%.`);
  return v;
}

function lookBundle(v: unknown, where: string): StoredLookbook["bundle"] | undefined {
  if (v === null || v === undefined) return undefined;
  const o = asObject(v);
  rejectUnknownFields(o, ["enabled", "defaultPercent"]);
  // No default sent = the owner's default (20%); 0 is a valid choice (only looks with their own % get a discount).
  return { enabled: o.enabled === true, defaultPercent: bundlePercent(o.defaultPercent ?? LOOK_BUNDLE_DEFAULT_PERCENT, `${where} default discount`) };
}

/** LB-A8: ids of the sections a layout's lookbook may follow (its own built-in blocks, not itself). */
export const LOOKBOOK_AFTER_IDS: Record<LandingLayout, ReadonlySet<string>> = {
  store: new Set(MOCK_HOMEPAGE.filter((b) => b.type !== "runway_lookbook").map((b) => b.id)),
  drop: new Set(MOCK_DROP_HOMEPAGE.filter((b) => b.type !== "runway_lookbook").map((b) => b.id)),
};

/** LB-A7 schedule + devices, same rules as hero slides. */
function lookbookTargeting(o: Record<string, unknown>, where: string): Pick<StoredLookbook, "startsAt" | "endsAt" | "devices"> {
  const startsAt = isoOrUndefined(o.startsAt, `${where} start`);
  const endsAt = isoOrUndefined(o.endsAt, `${where} end`);
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) throw new ValidationError(`${where}: the end must be after the start.`);
  let devices: Device[] | undefined;
  if (o.devices !== undefined && o.devices !== null) {
    if (!Array.isArray(o.devices) || o.devices.length < 1 || o.devices.length > 2 || o.devices.some((d) => d !== "mobile" && d !== "desktop") || new Set(o.devices).size !== o.devices.length) throw new ValidationError(`${where}: show on phones, desktop or both.`);
    devices = o.devices.length === 2 ? undefined : (o.devices as Device[]);
  }
  return { ...(startsAt ? { startsAt } : {}), ...(endsAt ? { endsAt } : {}), ...(devices ? { devices } : {}) };
}

export function parseLookbook(raw: unknown, where = "Runway lookbook", afterIds: ReadonlySet<string> = LOOKBOOK_AFTER_IDS.store): StoredLookbook {
  const o = asObject(raw);
  rejectUnknownFields(o, ["enabled", "title", "blurb", "ctaLabel", "firstNumber", "rail", "railImage", "looks", "startsAt", "endsAt", "devices", "credit", "theme", "after", "bundle", "source", "ugc"]);
  let source: string | undefined;
  if (o.source !== undefined && o.source !== null && o.source !== "") {
    if (typeof o.source !== "string" || o.source.length > 50 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(o.source)) throw new ValidationError(`${where}: choose a lookbook from the library list.`);
    source = o.source;
  }
  const bundle = lookBundle(o.bundle, where);
  // LB-A8: one of this layout's sections, or none (the built-in place).
  let after: string | undefined;
  if (o.after !== undefined && o.after !== null && o.after !== "") {
    if (typeof o.after !== "string" || !ID_RE.test(o.after) || !afterIds.has(o.after)) throw new ValidationError(`${where}: choose the section it comes after from the list.`);
    after = o.after;
  }
  const credit = text(o.credit, `${where} shoot credit`, 0, 80);
  const theme = lookbookTheme(o.theme, where);
  const seenKeys = new Set<string>();
  const { lookbookLooks: maxLooks, lookbookPieces: maxPieces, lookbookFirstNumber: maxNumber } = HOMEPAGE_LIMITS;
  if (typeof o.firstNumber !== "number" || !Number.isSafeInteger(o.firstNumber) || o.firstNumber < 1 || o.firstNumber > maxNumber) throw new ValidationError(`${where}: the first look number must be a whole number from 1 to ${maxNumber}.`);
  if (o.railImage !== "product" && o.railImage !== "look") throw new ValidationError(`${where}: choose what the rail cards show.`);
  if (!Array.isArray(o.looks) || o.looks.length < 2 || o.looks.length > maxLooks) throw new ValidationError(`${where}: 2–${maxLooks} looks.`);
  return {
    enabled: o.enabled !== false,
    title: text(o.title, `${where} title`, 2, 40),
    blurb: text(o.blurb, `${where} text`, 0, 200),
    ctaLabel: text(o.ctaLabel, `${where} button text`, 2, 24),
    firstNumber: o.firstNumber,
    rail: o.rail !== false,
    railImage: o.railImage,
    looks: o.looks.map((l, i) => {
      const w = `${where} look ${i + 1}`;
      const lo = asObject(l);
      rejectUnknownFields(lo, ["image", "alt", "productIds", "href", "model", "name", "story", "crops", "hotspots", "bundlePercent", "film", "key"]);
      if (lo.key !== undefined && (typeof lo.key !== "string" || !/^[a-z0-9]{10}$/.test(lo.key) || seenKeys.has(lo.key))) throw new ValidationError(`${where} look ${i + 1}: invalid look id. Reload the page.`);
      if (typeof lo.key === "string") seenKeys.add(lo.key);
      // LB-D6: a built film id from the allow-list (own-property lookup), or none.
      let film: string | undefined;
      if (lo.film !== undefined && lo.film !== null && lo.film !== "") {
        if (typeof lo.film !== "string" || !getFilm(lo.film)) throw new ValidationError(`${where} look ${i + 1}: choose one of the films.`);
        film = lo.film;
      }
      // An uploaded photo or one of the built-in looks — never a URL an admin typed.
      const image = typeof lo.image === "string" && (MEDIA_RE.test(lo.image) || LOOKBOOK_BUILTIN.has(lo.image)) ? lo.image : null;
      if (!image) throw new ValidationError(`${w}: upload a cut-out photo or choose a built-in look.`);
      const pieces = productIds(lo.productIds ?? [], `${w} pieces`, maxPieces);
      const name = text(lo.name, `${w} name`, 0, 40);
      const story = text(lo.story, `${w} styling note`, 0, 160);
      const crops = lookCrops(lo.crops, pieces, w);
      const hotspots = lookHotspots(lo.hotspots, pieces, w);
      return {
        image,
        alt: text(lo.alt, `${w} description`, 4, 140),
        productIds: pieces,
        href: lo.href === null || lo.href === undefined || lo.href === "" ? null : href(lo.href, `${w} button`),
        model: lookModel(lo.model, w),
        ...(name ? { name } : {}),
        ...(story ? { story } : {}),
        ...(crops ? { crops } : {}),
        ...(hotspots ? { hotspots } : {}),
        ...(lo.bundlePercent === null || lo.bundlePercent === undefined || lo.bundlePercent === "" ? {} : { bundlePercent: bundlePercent(lo.bundlePercent, `${w} discount`) }),
        ...(film ? { film } : {}),
        key: typeof lo.key === "string" ? lo.key : randomBytes(8).toString("hex").slice(0, 10),
      };
    }),
    ...lookbookTargeting(o, where),
    ...(credit ? { credit } : {}),
    ...(theme ? { theme } : {}),
    ...(after ? { after } : {}),
    ...(bundle ? { bundle } : {}),
    ...(source ? { source } : {}),
    ...(o.ugc === true ? { ugc: true } : {}),
  };
}

/** `drop` in the save body: each part content or null (built-in); parts left out keep what is stored. */
export function parseDrop(raw: unknown, current: StoredDrop | undefined): StoredDrop {
  const o = asObject(raw);
  rejectUnknownFields(o, ["hero", "seo", "spotlights", "points", "film", "intro", "marquee", "lookbook"]);
  const next: StoredDrop = { ...(current ?? {}) };
  if (o.lookbook !== undefined) {
    if (o.lookbook === null) delete next.lookbook;
    else next.lookbook = parseLookbook(o.lookbook, "Runway lookbook (drop)", LOOKBOOK_AFTER_IDS.drop);
  }
  if (o.film !== undefined) {
    if (o.film === null) delete next.film;
    else next.film = parseFilm(o.film, "Film band (drop)");
  }
  if (o.intro !== undefined) {
    if (o.intro === null) delete next.intro;
    else next.intro = parseFilm(o.intro, "Intro film (drop)");
  }
  if (o.marquee !== undefined) {
    if (o.marquee === null) delete next.marquee;
    else next.marquee = parseMarquee(o.marquee, "Word tapes (drop)");
  }
  if (o.hero !== undefined) {
    if (o.hero === null) delete next.hero;
    else next.hero = parseHeroSlides(o.hero);
    if (next.hero?.length === 0) delete next.hero;
  }
  if (o.seo !== undefined) {
    if (o.seo === null) delete next.seo;
    else next.seo = parseSeo(o.seo);
  }
  if (o.spotlights !== undefined) {
    if (o.spotlights === null) delete next.spotlights;
    else next.spotlights = parseSpotlights(o.spotlights);
  }
  if (o.points !== undefined) {
    if (o.points === null) delete next.points;
    else next.points = parsePoints(o.points);
  }
  return next;
}

/**
 * The admin's save body `{ hero?, campaign?, seo?, ambassador?, limited? }`: each part is either the new content or
 * `null` (go back to the built-in content). Parts left out keep what is stored.
 */
export function parseHomepage(body: Record<string, unknown>, current: HomepageContent | undefined): HomepageContent {
  rejectUnknownFields(body, ["revision", "layout", "drop", "hero", "campaign", "seo", "ambassador", "limited", "film", "intro", "marquee", "lookbook"]);
  const next: HomepageContent = { ...(current ?? {}) };
  if (body.lookbook !== undefined) {
    if (body.lookbook === null) delete next.lookbook;
    else next.lookbook = parseLookbook(body.lookbook, "Runway lookbook", LOOKBOOK_AFTER_IDS.store);
  }
  if (body.film !== undefined) {
    if (body.film === null) delete next.film;
    else next.film = parseFilm(body.film);
  }
  if (body.intro !== undefined) {
    if (body.intro === null) delete next.intro;
    else next.intro = parseFilm(body.intro, "Intro film");
  }
  if (body.marquee !== undefined) {
    if (body.marquee === null) delete next.marquee;
    else next.marquee = parseMarquee(body.marquee);
  }
  if (body.layout !== undefined) {
    // null = no admin choice: follow LANDING_LAYOUT (or the full store).
    if (body.layout === null) delete next.layout;
    else if (body.layout !== "store" && body.layout !== "drop") throw new ValidationError("Choose the landing page: full store, exclusive drop, or follow the environment.");
    else next.layout = body.layout;
  }
  if (body.drop !== undefined) {
    if (body.drop === null) delete next.drop;
    else next.drop = parseDrop(body.drop, current?.drop);
  }
  if (body.hero !== undefined) {
    if (body.hero === null) delete next.hero;
    else next.hero = parseHeroSlides(body.hero);
    if (next.hero?.length === 0) delete next.hero;
  }
  if (body.campaign !== undefined) {
    if (body.campaign === null) delete next.campaign;
    else next.campaign = parseCampaign(body.campaign);
  }
  if (body.seo !== undefined) {
    if (body.seo === null) delete next.seo;
    else next.seo = parseSeo(body.seo);
  }
  if (body.ambassador !== undefined) {
    if (body.ambassador === null) delete next.ambassador;
    else next.ambassador = parseAmbassador(body.ambassador);
  }
  if (body.limited !== undefined) {
    if (body.limited === null) delete next.limited;
    else next.limited = parseLimited(body.limited);
  }
  return next;
}

// ── Built-in content (what the editor starts from) ──────────────────────────────────────────────────

const DEFAULT_LOOK: FigureLook = { top: "#151515", bottom: "#151515", skin: "#C9946B" };

const heroOf = (blocks: HomeBlock[]): StoredHeroSlide[] => {
  const hero = blocks.find((b) => b.type === "hero");
  return hero?.type === "hero"
    ? hero.slides.map((s) => ({
        id: s.id,
        enabled: true,
        kicker: s.kicker,
        headline: s.headline,
        subline: s.subline,
        cta: s.cta,
        textTone: s.textTone,
        desktopImage: s.image?.desktop ?? null,
        mobileImage: s.image?.mobile ?? null,
        alt: s.image?.alt ?? "",
        fill: s.placeholder.fill,
      }))
    : [];
};
const seoOf = (blocks: HomeBlock[]): StoredSeo => {
  const seo = blocks.find((b) => b.type === "seo");
  return seo?.type === "seo" ? { heading: seo.heading, groups: seo.groups, text: seo.text } : { heading: "More about shopping with us", groups: [], text: [] };
};

/** The film band (no slot) or the intro film at the top (`slot: "intro"`) of a layout, in the stored shape. */
const filmOf = (blocks: HomeBlock[], slot?: "intro"): StoredFilm => {
  const f = blocks.find((b) => b.type === "brand_film" && b.slot === slot);
  return f?.type === "brand_film"
    ? { enabled: true, film: f.film, label: f.label, eyebrow: f.eyebrow, cta: f.cta }
    : slot === "intro"
      ? { enabled: false, film: "store-walkthrough", label: "Walk through The Alpha Hood store", eyebrow: "", cta: null }
      : { enabled: false, film: "logo-intro", label: "The Alpha Hood logo film", eyebrow: "", cta: null };
};
const marqueeOf = (blocks: HomeBlock[]): StoredMarquee => {
  const m = blocks.find((b) => b.type === "marquee");
  return m?.type === "marquee"
    ? { enabled: true, front: m.front, back: m.back, liveLinks: m.links !== "none" }
    : { enabled: false, front: ["New drops every week"], back: ["Designed in India"], liveLinks: false };
};

/** The layout's runway lookbook in the stored shape (built-in = the placeholder looks; pieces are picked by the admin). */
const lookbookOf = (blocks: HomeBlock[]): StoredLookbook => {
  const b = blocks.find((x) => x.type === "runway_lookbook");
  if (b?.type === "runway_lookbook") return { enabled: true, title: b.title, blurb: b.blurb, ctaLabel: b.ctaLabel, firstNumber: b.firstNumber, rail: b.rail, railImage: b.railImage, looks: b.looks.map((l) => ({ ...l, productIds: [...l.productIds] })) };
  return { enabled: false, title: "The lookbook", blurb: "", ctaLabel: "Shop the look", firstNumber: 1, rail: true, railImage: "product", looks: LOOKBOOK_IMAGES.slice(0, 3).map((image, i) => ({ image, alt: `Look ${i + 1}`, productIds: [], href: null, model: null, key: `demolook0${i + 1}` })) };
};

/** The built-in drop parts in the stored shape (spotlight product ids are empty: the admin picks them). */
export function builtInDrop(dropBlocks: HomeBlock[]): Required<StoredDrop> {
  const points = dropBlocks.find((b) => b.type === "exclusive_points");
  return {
    hero: heroOf(dropBlocks),
    seo: seoOf(dropBlocks),
    spotlights: dropBlocks.flatMap((b) =>
      b.type === "product_spotlight" ? [{ lead: b.lead, title: b.title, productId: b.productId, details: b.details, signedBy: b.signedBy, editionSize: b.editionSize, reverse: b.reverse }] : [],
    ),
    points: points?.type === "exclusive_points" ? { title: points.title, points: points.points } : { title: "Why it's exclusive", points: [] },
    film: filmOf(dropBlocks),
    intro: filmOf(dropBlocks, "intro"),
    marquee: marqueeOf(dropBlocks),
    lookbook: lookbookOf(dropBlocks),
  };
}

/** The built-in parts in the stored shape, so "Customise" starts from what the store shows today. */
export function builtInContent(blocks: HomeBlock[], dropBlocks: HomeBlock[] = []): Required<HomepageContent> & { drop: Required<StoredDrop> } {
  const hero = blocks.find((b) => b.type === "hero");
  const campaign = blocks.find((b) => b.type === "campaign_band");
  const amb = blocks.find((b) => b.type === "ambassador");
  const ltd = blocks.find((b) => b.type === "limited_edition");
  const strip = <T extends { type: string; id: string }>(b: T) => {
    const { type: _t, id: _i, ...rest } = b;
    void _t;
    void _i;
    return rest;
  };
  void hero;
  return {
    layout: "store",
    drop: builtInDrop(dropBlocks),
    ambassador:
      amb?.type === "ambassador"
        ? { enabled: true, ...(strip(amb) as Omit<StoredAmbassador, "enabled">) }
        : { enabled: false, eyebrow: "", line1: "Signed by", line2: "our ambassador", text: "", ambassadorName: "Ambassador", cta: { label: "Shop now", href: "/collections/new-in" }, desktopImage: MASCOT_HERO["hood-up"].desktop, mobileImage: MASCOT_HERO["hood-up"].mobile, alt: "Brand ambassador", productIds: [] },
    limited:
      ltd?.type === "limited_edition"
        ? { enabled: true, ...(strip(ltd) as Omit<StoredLimited, "enabled">) }
        : { enabled: false, eyebrow: "", line1: "Limited", line2: "Edition.", text: "", cta: { label: "Shop the drop", href: "/collections/new-in" }, editionSize: null, cutoutImage: MASCOT["alpha-01-hero-stance"].src, cutoutAlt: "Limited edition", sceneImage: MASCOT["scene-25-lookbook"].src, signatureImage: null, productIds: [] },
    hero: heroOf(blocks),
    campaign:
      campaign?.type === "campaign_band"
        ? { enabled: true, kicker: campaign.kicker, headline: campaign.headline, text: campaign.text, cta: campaign.cta, image: campaign.image.src, alt: campaign.image.alt, bg: campaign.image.bg }
        : { enabled: false, kicker: "", headline: ["New season"], text: "", cta: { label: "Shop now", href: "/collections/new-in" }, image: MASCOT["scene-22-the-pack"].src, alt: "Campaign image", bg: null },
    seo: seoOf(blocks),
    film: filmOf(blocks),
    intro: filmOf(blocks, "intro"),
    marquee: marqueeOf(blocks),
    lookbook: lookbookOf(blocks),
  };
}

// ── Apply (storefront) ──────────────────────────────────────────────────────────────────────────────

function heroSlide(s: StoredHeroSlide): HeroSlide {
  const desktop = s.desktopImage ?? s.mobileImage;
  const mobile = s.mobileImage ?? s.desktopImage;
  return {
    id: s.id,
    kicker: s.kicker,
    headline: s.headline,
    subline: s.subline,
    cta: s.cta,
    textTone: s.textTone,
    ...(desktop && mobile ? { image: { desktop, mobile, alt: s.alt } } : {}),
    placeholder: { fill: s.fill, look: DEFAULT_LOOK },
    ...(s.startsAt ? { startsAt: s.startsAt } : {}),
    ...(s.endsAt ? { endsAt: s.endsAt } : {}),
    ...(s.devices ? { devices: s.devices } : {}),
  };
}

/**
 * `LANDING_LAYOUT` environment variable: "drop" or "store" — the deployment's default landing page, used while the
 * admin hasn't chosen one. Empty / anything else = not set.
 */
export function envLandingLayout(env: Record<string, string | undefined> = process.env): LandingLayout | null {
  const v = env.LANDING_LAYOUT?.trim().toLowerCase();
  return v === "drop" || v === "store" ? v : null;
}

/**
 * Which landing page is live, in this order: the admin's choice (Admin → Homepage → Landing page layout), else
 * `LANDING_LAYOUT`, else the full store. "Follow the environment" in the admin clears the admin's choice.
 */
export const landingLayout = (content: HomepageContent | null | undefined, env: Record<string, string | undefined> = process.env): LandingLayout =>
  content?.layout === "drop" || content?.layout === "store" ? content.layout : (envLandingLayout(env) ?? "store");

/**
 * The homepage blocks with the admin's content in place of the built-in parts. `blocks` is the built-in list of the
 * live layout (full store or drop); for the drop, its own hero / SEO / spotlights / points are used.
 */
export function applyHomepage(blocks: HomeBlock[], content: HomepageContent | null | undefined, layout: LandingLayout = "store"): HomeBlock[] {
  if (!content) return blocks;
  const drop = layout === "drop" ? content.drop : undefined;
  const heroContent = layout === "drop" ? drop?.hero : content.hero;
  const seoContent = layout === "drop" ? drop?.seo : content.seo;
  const filmContent = layout === "drop" ? drop?.film : content.film;
  const introContent = layout === "drop" ? drop?.intro : content.intro;
  const marqueeContent = layout === "drop" ? drop?.marquee : content.marquee;
  const lookbookContent = layout === "drop" ? drop?.lookbook : content.lookbook;
  let spotlightsDone = false;
  const out: HomeBlock[] = [];
  for (const block of blocks) {
    // Each film keeps its own slot: the intro film's content never lands on the film band, and the other way round.
    const ownFilm = block.type === "brand_film" ? (block.slot === "intro" ? introContent : filmContent) : undefined;
    if (block.type === "brand_film" && ownFilm) {
      const { enabled, ...rest } = ownFilm;
      if (enabled) out.push({ ...block, ...rest });
      continue;
    }
    if (block.type === "marquee" && marqueeContent) {
      if (!marqueeContent.enabled) continue;
      // The colour below and which links fit stay as the layout defines them; the admin can only switch them off.
      const links = marqueeContent.liveLinks ? (block.links === "none" ? (layout === "drop" ? "drop" : "categories") : block.links) : "none";
      out.push({ ...block, front: marqueeContent.front, back: marqueeContent.back, links });
      continue;
    }
    if (block.type === "runway_lookbook" && lookbookContent) {
      const { enabled, ...rest } = lookbookContent;
      if (enabled) out.push({ ...block, ...rest });
      continue;
    }
    if (block.type === "product_spotlight" && drop?.spotlights) {
      // The admin's list replaces the built-in spotlights, at the first one's place.
      if (!spotlightsDone) {
        spotlightsDone = true;
        drop.spotlights.forEach((sp, i) => out.push({ ...block, id: `spotlight-${i + 1}`, ...sp, demoCategory: undefined }));
      }
      continue;
    }
    if (block.type === "exclusive_points" && drop?.points) {
      out.push({ ...block, title: drop.points.title, points: drop.points.points });
      continue;
    }
    if (block.type === "hero" && heroContent) {
      const slides = heroContent.filter((s) => s.enabled).map(heroSlide);
      if (slides.length) out.push({ ...block, slides });
      continue;
    }
    if (block.type === "campaign_band" && content.campaign) {
      const c = content.campaign;
      if (!c.enabled) continue;
      out.push({
        ...block,
        kicker: c.kicker,
        headline: c.headline,
        text: c.text,
        cta: c.cta,
        image: { src: c.image, width: 1200, height: 1500, bg: c.bg ?? (builtinBg.get(c.image) ?? null), alt: c.alt },
      });
      continue;
    }
    if (block.type === "seo" && seoContent) {
      out.push({ ...block, heading: seoContent.heading, groups: seoContent.groups, text: seoContent.text });
      continue;
    }
    if (block.type === "ambassador" && content.ambassador) {
      const { enabled, ...rest } = content.ambassador;
      if (enabled) out.push({ ...block, ...rest });
      continue;
    }
    if (block.type === "limited_edition" && content.limited) {
      const { enabled, ...rest } = content.limited;
      if (enabled) out.push({ ...block, ...rest });
      continue;
    }
    out.push(block);
  }
  return placeLookbook(out);
}

/** LB-A8: move the runway lookbook to just after the section the admin chose (if that section is on the page). */
export function placeLookbook(blocks: HomeBlock[]): HomeBlock[] {
  const at = blocks.findIndex((b) => b.type === "runway_lookbook");
  const lb = blocks[at];
  if (at < 0 || lb.type !== "runway_lookbook" || !lb.after) return blocks;
  const rest = blocks.filter((_, i) => i !== at);
  const anchor = rest.findIndex((b) => b.id === lb.after);
  if (anchor < 0) return blocks;
  return [...rest.slice(0, anchor + 1), lb, ...rest.slice(anchor + 1)];
}
