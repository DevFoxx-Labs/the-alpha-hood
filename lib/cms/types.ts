import type { GarmentKind } from "@/lib/commerce/types";
import type { AnnouncementMessage, MenuTab, NavLink } from "./mock";

/**
 * CMS content model (CMS-01/02). Platform-neutral like lib/commerce: Sanity / Contentful / Strapi /
 * Shopify metaobjects map onto these types in their adapter (provider decision pending — PRD §9).
 */
export type Device = "mobile" | "desktop";

/** CMS-02 scheduling + device targeting, available on every block and hero slide. */
export interface Targeting {
  /** ISO timestamps; inclusive start, exclusive end. */
  startsAt?: string;
  endsAt?: string;
  /** Omit for all devices. */
  devices?: Device[];
}

export interface FigureLook {
  top: string;
  bottom: string;
  skin?: string;
}

/** HOME-01. `image` URLs come from the CMS asset pipeline; until the shoot, `placeholder` drives the art. */
export interface HeroSlide extends Targeting {
  id: string;
  kicker: string;
  /** Lines of the giant Anton headline. */
  headline: string[];
  subline: string;
  cta: { label: string; href: string };
  textTone: "volt" | "white";
  image?: { desktop: string; mobile: string; alt: string };
  placeholder: { fill: string; look: FigureLook };
}

/** Campaign / mascot art for a tile or band: a /public path plus the colour baked into its background. */
export interface TileImage {
  src: string;
  width: number;
  height: number;
  /** Panel colour so the image edge disappears (null = transparent image). */
  bg: string | null;
}

export type HomeBlock = Targeting & { id: string } & (
    | { type: "hero"; slides: HeroSlide[] }
    | { type: "category_rail"; lead: string; title: string; viewAllHref: string }
    | { type: "promo_band"; left: string; right: string; highlight: string; href: string; image?: TileImage }
    | {
        type: "collection_tiles";
        tiles: { title: string; tagline: string; href: string; fill: string; look: FigureLook; image?: TileImage }[];
      }
    | {
        /**
         * Brand-ambassador exclusives (signed pieces). Full-bleed scene with two giant headline lines sweeping in from
         * opposite sides (the GymYardHQ hero, set for a mid-page band). Images: `/api/media/…` or a built-in path.
         */
        type: "ambassador";
        eyebrow: string;
        line1: string;
        line2: string;
        text: string;
        ambassadorName: string;
        cta: { label: string; href: string };
        desktopImage: string;
        mobileImage: string;
        alt: string;
        /** Hand-picked products (≤ 4). Empty = none shown. */
        productIds: string[];
      }
    | {
        /** Limited-edition drop: pinned full-height stage, line 1 behind the art, line 2 in front (GymYardHQ finale). */
        type: "limited_edition";
        eyebrow: string;
        line1: string;
        line2: string;
        text: string;
        cta: { label: string; href: string };
        /** Pieces in the edition ("Edition of 100"); null = not shown. */
        editionSize: number | null;
        /** Cut-out (transparent PNG) on the left, e.g. the ambassador holding the piece. */
        cutoutImage: string;
        cutoutAlt: string;
        /** Scene on the right (desktop). */
        sceneImage: string;
        /**
         * The ambassador's real signature (uploaded transparent PNG); it writes itself on under the call to action and
         * adds "Signed" to the stamp. Empty = no signature and no "Signed" claim — never a made-up one.
         */
        signatureImage?: string | null;
        productIds: string[];
      }
    | {
        /**
         * Drop layout: one style, big — photos, price (no MRP), colour swatches that switch the photos, sizes and Add to
         * bag right on the homepage. `productId` = any colour of the style; every colour of it is shown.
         */
        type: "product_spotlight";
        lead: string;
        title: string;
        productId: string;
        /** Built-in demo only: used when `productId` isn't in the catalogue (pick a style from this category). */
        demoCategory?: string;
        details: string[];
        signedBy: string | null;
        editionSize: number | null;
        /** Photo on the right (desktop). */
        reverse: boolean;
      }
    | {
        /** Drop layout: why the pieces are worth it (signed, numbered, certificate, packaging). */
        type: "exclusive_points";
        title: string;
        points: { title: string; text: string }[];
      }
    | {
        /** Editorial band: art on one side, headline + CTA on the other (MASCOT_PROMPTS §7 collection launch). */
        type: "campaign_band";
        kicker: string;
        headline: string[];
        text: string;
        cta: { label: string; href: string };
        image: TileImage & { alt: string };
      }
    | {
        type: "offer_tiles";
        tiles: { lines: string[]; price: string; href: string; art: GarmentKind; colour: string; dark?: boolean }[];
      }
    | {
        type: "product_tabs";
        title: string;
        viewAllHref: string;
        perTab: number;
        tabs: { label: string; category?: string }[];
      }
    | { type: "product_grid"; lead?: string; title: string; viewAllHref: string; sort: "featured" | "newest"; limit: number }
    | { type: "shop_the_look"; lookId: string; lead: string; title: string }
    | { type: "club_band"; title: string; text: string; cta: { label: string; href: string } }
    | { type: "ugc_grid"; title: string; text: string }
    | { type: "trust_strip" }
    | {
        /**
         * Two crossed "caution tape" word strips under the hero (the GymYardHQ marquee, doubled): a volt tape in front
         * and a black tape behind, running opposite ways. Mostly decorative; the front tape's links are shortcuts to
         * pages the menu already offers.
         */
        type: "marquee";
        /** Words on the volt tape (front). */
        front: string[];
        /** Words on the black tape (behind). */
        back: string[];
        /** Colour of the section below, so the gaps around the tilted tapes blend in (the hero above is always dark). */
        below: "dark" | "light";
        /**
         * Live links added to the front tape: the store's categories, or (drop layout) the drop's spotlight pieces plus
         * the pieces left in the limited edition, from real stock.
         */
        links: "categories" | "drop" | "none";
      }
    | {
        /**
         * Brand film band: a short muted film on black that plays only while it is on screen, after the page has loaded
         * (never for reduced motion / Data-Saver unless the visitor presses play). 16:9 on desktop, a 4:5 centre crop on
         * phones. Page load only fetches the poster still.
         */
        type: "brand_film";
        /**
         * "intro" = the intro film at the very top of the page (its still is the LCP image: loaded eagerly with high
         * priority; Admin → Homepage → Intro film). Absent = the film band further down (lazy still; → Film band).
         */
        slot?: "intro";
        /** Id in lib/brand/films.json (built by scripts/build-brand-film.py). Unknown id = block not shown. */
        film: string;
        /** Accessible name of the band, e.g. "The Alpha Hood logo film". */
        label: string;
        /** Small line under the film; empty = none. */
        eyebrow: string;
        cta: { label: string; href: string } | null;
      }
    | {
        /**
         * Runway lookbook (components/store/runway-lookbook.tsx): cut-out looks queue in depth across a pinned stage;
         * scrolling walks them forward one by one, and the rail beside the stage shows the pieces of the front look.
         * Admin → Homepage → Runway lookbook (each layout has its own).
         */
        type: "runway_lookbook";
        title: string;
        /** Small text under the title; empty = none. */
        blurb: string;
        /** "Shop the look" button text. */
        ctaLabel: string;
        /** Number of the first look ("Look 21"). */
        firstNumber: number;
        /** Show the product rail beside the stage (desktop; phones never show it). */
        rail: boolean;
        /** Rail card picture: the product's own photo (else a crop of the look), or always a crop of the look. */
        railImage: "product" | "look";
        looks: {
          /** Cut-out figure (transparent PNG / WebP): `/api/media/…` or a built-in lookbook image. */
          image: string;
          alt: string;
          /** Pieces shown in the rail for this look, in order (≤ 4). */
          productIds: string[];
          /** "Shop the look" link; null = the first piece's page (no pieces = no button). */
          href: string | null;
          /** LB-C1: what the model wears, e.g. { height: "6'0\"", size: "M" }; absent / null = not shown. */
          model?: { height: string; size: string } | null;
          /** LB-A5: look name and styling note; absent = none. */
          name?: string;
          story?: string;
          /** LB-A2: per-piece slice of the look (fractions), keyed by product id. */
          crops?: Record<string, { top: number; bottom: number; x: number }>;
          /** LB-B7: per-piece dot on the figure (fractions), keyed by product id. */
          hotspots?: Record<string, { x: number; y: number }>;
          /** LB-B4: this look's own discount %; absent = the default. */
          bundlePercent?: number | null;
          /** LB-D6: id of a built film (lib/brand/films.json); absent = no video. */
          film?: string;
        }[];
        /** LB-C5: shoot credit under the blurb. */
        credit?: string;
        /** LB-A6: stage colours, display font, scroll speed; absent = light, Lexend, normal. */
        theme?: { stage: "light" | "dark"; font: "lexend" | "anton"; speed: "slow" | "normal" | "fast" };
        /** LB-A8: id of the section this follows; absent = its built-in place. */
        after?: string;
        /** LB-C4: show approved customer photos of each look's pieces. */
        ugc?: boolean;
      }
    | {
        type: "seo";
        heading: string;
        groups: { title: string; links: NavLink[] }[];
        text: string[];
      }
  );

export interface FooterContent {
  blurb: string;
  columns: { title: string; links: NavLink[] }[];
  newsletter: { heading: string; text: string };
  /** Only configured profiles are shown (no dead links). */
  social: { label: string; href: string }[];
  paymentMethods: string[];
}

/** PLP-05 merchandising tile inserted into listing grids. */
export interface ListingTile extends Targeting {
  id: string;
  kicker: string;
  lines: string[];
  /** Index of the line shown in volt. */
  highlightLine?: number;
  text: string;
  cta: { label: string; href: string };
}

export interface CmsAdapter {
  readonly name: string;
  getAnnouncements(): Promise<AnnouncementMessage[]>;
  getHeaderLinks(): Promise<NavLink[]>;
  getMenu(): Promise<{ tabs: MenuTab[]; footerTiles: { title: string; href: string; tone: "volt" | "black" }[] }>;
  getHomepage(): Promise<HomeBlock[]>;
  getFooter(): Promise<FooterContent>;
  getListingTile(): Promise<ListingTile | null>;
  /** SRCH-01 trending searches. */
  getTrendingSearches(): Promise<string[]>;
}
