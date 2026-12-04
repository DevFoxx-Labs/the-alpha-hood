"use client";

import { Add01Icon, ArrowDown01Icon, ArrowUp01Icon, Delete02Icon, ImageUpload01Icon, PencilEdit02Icon } from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import Image from "next/image";
import { useEffect, useId, useState } from "react";
import type { HomepageContent, LandingLayout, StoredAmbassador, StoredCampaign, StoredDrop, StoredFilm, StoredHeroSlide, LookbookCrop, LookbookHotspot, StoredLimited, StoredLookbook, StoredMarquee, StoredPoints, StoredSeo, StoredSpotlight } from "@/lib/cms/homepage";
import { cn } from "@/lib/utils";
import { adminApi, notify, useAdmin } from "./admin-shell";
import { type HoldColour, SoldOutHold } from "./sold-out-hold";
import { ProductPicker } from "./taxonomy";
import { RunwayLookbook } from "@/components/store/runway-lookbook";
import { pieceWarning } from "@/lib/cms/lookbook-admin";
import { lookKey } from "@/lib/cms/lookbook";
import { fitCutout, fitSignature, normaliseCutoutPng, type UploadKind, uploadMedia } from "./upload-media";
import { progressPhase, type UploadPhase, UploadProgress } from "./upload-progress";
import { AButton, AIcon, AInput, ALabel, ASelect, ATextarea, Card, Confirm, ErrorState, FormDialog, PageHeader, StatusBadge } from "./ui";

/**
 * Admin → Homepage: hero carousel, campaign band, SEO block. Each part is either the built-in content or the
 * admin's own; "Customise" starts from what the store shows today, "Use built-in" goes back. The screen only
 * collects choices — the server (lib/cms/homepage.ts) validates every field, link and image and refuses a stale save.
 */
interface View {
  revision: number;
  content: HomepageContent;
  builtIn: Required<HomepageContent> & { drop: Required<StoredDrop> };
  builtInImages: string[];
  /** Built-in cut-out looks for the runway lookbook (placeholders). */
  lookbookImages: string[];
  /** LB-D4 look counts (consented visitors, this server since it started). */
  lookbookStats: { since: string | null; places: Record<string, LookStatsRow[]> };
  /** LB-A8: the sections of each layout the lookbook may follow, in page order. */
  lookbookAfter: Record<LandingLayout, { id: string; label: string }[]>;
  /** LB-D3: library lookbooks the homepage lookbook can show. */
  library: { slug: string; title: string; status: string }[];
  /** Film ids built by scripts/build-brand-film.py. */
  films: string[];
  productTitles: Record<string, string>;
  /** Live stock of every colour of each picked product's style. */
  stock: Record<string, StyleStock>;
  /** LANDING_LAYOUT on the server (used while the admin hasn't chosen); null = not set. */
  envLayout: LandingLayout | null;
  /** What the store shows right now. */
  liveLayout: LandingLayout;
  limits: { slides: number; headlineLines: number; seoGroups: number; seoLinks: number; seoParagraphs: number; ambassadorProducts: number; limitedProducts: number; editionMax: number; spotlights: number; spotlightDetails: number; points: number; tapeWords: number; tapeWordLength: number; lookbookLooks: number; lookbookPieces: number; lookbookFirstNumber: number; lookBundleMax: number; lookBundleDefault: number };
}

/** Limits the lookbook form needs (homepage view or library view). */
export type LookbookLimits = Pick<View["limits"], "lookbookLooks" | "lookbookPieces" | "lookbookFirstNumber" | "lookBundleMax" | "lookBundleDefault">;

export interface LookStatsRow {
  /** The look's stable key. */
  key: string;
  view: number;
  piece: number;
  add: number;
  share: number;
  save: number;
  /** Orders that held every piece of the look. */
  order: number;
  addRate: number;
}

export interface StyleStock {
  styleId: string;
  colours: (HoldColour & { sku: string; sizes: { label: string; stock: number }[] })[];
}

const errText = (e: unknown, fallback = "Something went wrong.") => (e instanceof Error ? e.message : fallback);
const imageName = (p: string) => (p.startsWith("/api/media/") ? "Uploaded photo" : (p.split("/").pop() ?? p).replace(/\.\w+$/, "").replaceAll("-", " "));

function useLeaveGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
}

function IconButton({ icon, label, onClick, disabled, tone }: { icon: IconSvgElement; label: string; onClick?: () => void; disabled?: boolean; tone?: "danger" }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35",
        tone === "danger" && "hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400",
      )}
    >
      <AIcon icon={icon} />
    </button>
  );
}

function move<T>(list: T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

function Check({ id, checked, onChange, label }: { id: string; checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-center gap-2 text-sm">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-[hsl(var(--primary))]" />
      {label}
    </label>
  );
}

export function Field({ id, label, help, children }: { id: string; label: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <ALabel htmlFor={id}>{label}</ALabel>
      {children}
      {help ? <p className="text-xs text-muted-foreground">{help}</p> : null}
    </div>
  );
}

function Preview({ src, className, contain }: { src: string | null; className?: string; contain?: boolean }) {
  return (
    // Signatures preview on the finale's volt, uncropped, so you see what the store shows.
    <div className={cn("relative shrink-0 overflow-hidden rounded-md border border-border", contain ? "bg-[#F4E04D]" : "bg-muted", className)}>
      {src ? <Image src={src} alt="" fill sizes="160px" className={contain ? "object-contain p-1" : "object-cover"} /> : <span className="absolute inset-0 grid place-items-center text-[10px] text-muted-foreground">No image</span>}
    </div>
  );
}

/**
 * Upload a JPEG / PNG to our own media store, or pick one of the built-in brand images. `kind="signature"` accepts any
 * size and offers Auto-fit (paper → transparent, trimmed, sized for the page) or Use as uploaded.
 */
function ImagePicker({ id, label, value, onChange, builtIns, allowNone, help, aspect, kind = "photo" }: { id: string; label: string; value: string | null; onChange: (v: string | null) => void; builtIns: string[]; allowNone: boolean; help: string; aspect: string; kind?: UploadKind }) {
  const [phase, setPhase] = useState<UploadPhase>({ step: "idle" });
  const [fit, setFit] = useState<"auto" | "original">("auto");
  const busy = phase.step !== "idle";
  const signature = kind === "signature";
  async function upload(file: File | undefined) {
    if (!file) return;
    // "Use as uploaded" cut-outs must already be transparent PNGs; "Remove plain background" takes a JPEG or PNG photo.
    if (kind === "cutout" && fit === "original" && file.type !== "image/png") return notify("error", "A ready cut-out must be a PNG with a transparent background — or choose “Remove plain background”.");
    if (file.type !== "image/jpeg" && file.type !== "image/png") return notify("error", "Use a JPEG or PNG image.");
    try {
      let body: Blob = file;
      if (signature && fit === "auto") {
        setPhase({ step: "preparing" });
        body = await fitSignature(file);
      } else if (kind === "cutout" && fit === "auto") {
        // LB-A4: in this browser only — the photo isn't sent anywhere else.
        setPhase({ step: "preparing" });
        body = await fitCutout(file);
      } else if (kind === "cutout") {
        // A 16-bit / interlaced PNG becomes the 8-bit PNG the server reads (transparency kept).
        setPhase({ step: "preparing" });
        body = await normaliseCutoutPng(file);
      }
      setPhase({ step: "sending", pct: 0 });
      const done = await uploadMedia(body, { kind, onProgress: (pct) => setPhase(progressPhase(pct)) });
      onChange(done.url);
      notify("success", signature ? "Signature uploaded. Save to publish it." : kind === "cutout" ? "Cut-out checked and uploaded. Save to publish it." : "Photo uploaded. Save to publish it.");
    } catch (e) {
      notify("error", errText(e, "Upload failed."));
    } finally {
      setPhase({ step: "idle" });
    }
  }
  const options = [...(allowNone ? [{ value: "__none", label: signature ? "No signature" : "No image (placeholder drawing)" }] : []), ...(value?.startsWith("/api/media/") ? [{ value, label: signature ? "Uploaded signature" : kind === "cutout" ? "Uploaded cut-out" : "Uploaded photo" }] : []), ...builtIns.map((b) => ({ value: b, label: `Built-in: ${imageName(b)}` }))];
  return (
    <fieldset className="space-y-2 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-medium">{label}</legend>
      <div className="flex items-start gap-3">
        <Preview src={value} className={aspect} contain={signature} />
        <div className="min-w-0 flex-1 space-y-2">
          {signature || kind === "cutout" ? (
            <div role="radiogroup" aria-label={signature ? "How to use the uploaded signature" : "How to prepare the cut-out"} className="space-y-1.5">
              {(signature
                ? ([
                    ["auto", "Auto-fit (recommended)", "Any size or photo of paper: white paper turns transparent, empty edges are trimmed and it's sized for the page."],
                    ["original", "Use as uploaded", "Exactly your file. Best for a ready transparent PNG; a JPEG keeps its white box."],
                  ] as const)
                : ([
                    ["auto", "Remove plain background", "For a head-to-toe photo on a plain, even backdrop (studio wall, white sheet). Done in this browser; the edges are trimmed and it's sized for the stage. Check the preview."],
                    ["original", "Use as uploaded", "Your file exactly — it must already be a PNG with a transparent background."],
                  ] as const)
              ).map(([v, title, note]) => (
                <label key={v} className={cn("flex cursor-pointer items-start gap-2 rounded-md border p-2 text-xs", fit === v ? "border-primary bg-primary/5" : "border-border", busy && "pointer-events-none opacity-60")}>
                  <input type="radio" name={`${id}-fit`} value={v} checked={fit === v} disabled={busy} onChange={() => setFit(v)} className="mt-0.5 accent-[hsl(var(--primary))]" />
                  <span>
                    <span className="block font-medium">{title}</span>
                    <span className="block text-muted-foreground">{note}</span>
                  </span>
                </label>
              ))}
            </div>
          ) : null}
          <label className={cn("inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-accent", busy && "pointer-events-none opacity-50")}>
            <AIcon icon={ImageUpload01Icon} />
            {busy ? "Uploading…" : signature ? "Upload signature" : kind === "cutout" ? "Upload cut-out (PNG)" : "Upload photo"}
            <input id={id} type="file" accept={kind === "cutout" && fit === "original" ? "image/png" : "image/jpeg,image/png"} className="sr-only" disabled={busy} onChange={(e) => void upload(e.target.files?.[0]).finally(() => (e.target.value = ""))} />
          </label>
          <UploadProgress phase={phase} />
          <ASelect label={`${label}: choose`} className="w-full" value={value ?? "__none"} onValueChange={(v) => onChange(v === "__none" ? null : v)} options={options} />
          <p className="text-xs text-muted-foreground">{help}</p>
        </div>
      </div>
    </fieldset>
  );
}

const toLocalInput = (iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : undefined);

const blankSlide = (n: number): StoredHeroSlide => ({
  id: `slide-${Date.now().toString(36)}-${n}`,
  enabled: true,
  kicker: "",
  headline: ["New", "drop"],
  subline: "",
  cta: { label: "Shop now", href: "/collections/new-in" },
  textTone: "white",
  desktopImage: null,
  mobileImage: null,
  alt: "",
  fill: "#0a0a0a",
});

// ── Screen ───────────────────────────────────────────────────────────────────────────────────────

export function HomepageScreen() {
  const { can } = useAdmin();
  const canEdit = can("catalog.write");
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The admin's landing page choice (saved with the rest); null = follow LANDING_LAYOUT / the full store. */
  const [layout, setLayout] = useState<LandingLayout | null>(null);
  /** Which layout's own hero / SEO the cards below edit. */
  const [target, setTarget] = useState<LandingLayout>("store");
  const [storeHero, setStoreHero] = useState<StoredHeroSlide[] | null>(null);
  const [dropHero, setDropHero] = useState<StoredHeroSlide[] | null>(null);
  const [dropSeo, setDropSeo] = useState<StoredSeo | null>(null);
  const [spotlights, setSpotlights] = useState<StoredSpotlight[] | null>(null);
  const [points, setPoints] = useState<StoredPoints | null>(null);
  const [campaign, setCampaign] = useState<StoredCampaign | null>(null);
  const [storeSeo, setStoreSeo] = useState<StoredSeo | null>(null);
  const [ambassador, setAmbassador] = useState<StoredAmbassador | null>(null);
  const [limited, setLimited] = useState<StoredLimited | null>(null);
  const [storeFilm, setStoreFilm] = useState<StoredFilm | null>(null);
  const [dropFilm, setDropFilm] = useState<StoredFilm | null>(null);
  const [storeIntro, setStoreIntro] = useState<StoredFilm | null>(null);
  const [dropIntro, setDropIntro] = useState<StoredFilm | null>(null);
  const [storeTapes, setStoreTapes] = useState<StoredMarquee | null>(null);
  const [dropTapes, setDropTapes] = useState<StoredMarquee | null>(null);
  const [storeLookbook, setStoreLookbook] = useState<StoredLookbook | null>(null);
  const [dropLookbook, setDropLookbook] = useState<StoredLookbook | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<{ index: number | null; slide: StoredHeroSlide } | null>(null);
  const [nonce, setNonce] = useState(0);
  useLeaveGuard(dirty);

  useEffect(() => {
    let cancelled = false;
    adminApi<View>("/api/admin/homepage")
      .then((v) => {
        if (cancelled) return;
        setView(v);
        setStoreHero(v.content.hero ?? null);
        setLayout(v.content.layout ?? null);
        setTarget(v.liveLayout);
        setDropHero(v.content.drop?.hero ?? null);
        setDropSeo(v.content.drop?.seo ?? null);
        setSpotlights(v.content.drop?.spotlights ?? null);
        setPoints(v.content.drop?.points ?? null);
        setCampaign(v.content.campaign ?? null);
        setStoreSeo(v.content.seo ?? null);
        setAmbassador(v.content.ambassador ?? null);
        setLimited(v.content.limited ?? null);
        setStoreFilm(v.content.film ?? null);
        setDropFilm(v.content.drop?.film ?? null);
        setStoreIntro(v.content.intro ?? null);
        setDropIntro(v.content.drop?.intro ?? null);
        setStoreTapes(v.content.marquee ?? null);
        setDropTapes(v.content.drop?.marquee ?? null);
        setStoreLookbook(v.content.lookbook ?? null);
        setDropLookbook(v.content.drop?.lookbook ?? null);
        setTitles(v.productTitles);
        setDirty(false);
        setError(null);
      })
      .catch((e) => !cancelled && setError(errText(e, "Couldn't load.")));
    return () => {
      cancelled = true;
    };
  }, [nonce]);
  const reload = () => setNonce((n) => n + 1);
  // After "Show as sold out" is switched: refresh only the stock / sign-ups, keeping unsaved edits.
  const refreshStock = () =>
    adminApi<View>("/api/admin/homepage")
      .then((v) => setView((cur) => (cur ? { ...cur, stock: v.stock } : cur)))
      .catch(() => notify("error", "Switched — reload the page to see the latest stock."));
  const change = <T,>(set: (v: T) => void) => (v: T) => (set(v), setDirty(true));
  const editLayout = change(setLayout);
  const editSpotlights = change(setSpotlights);
  const editPoints = change(setPoints);
  // The hero and SEO cards edit the layout picked in "Edit content for".
  const hero = target === "drop" ? dropHero : storeHero;
  const editHero = target === "drop" ? change(setDropHero) : change(setStoreHero);
  const editCampaign = change(setCampaign);
  const seo = target === "drop" ? dropSeo : storeSeo;
  const editSeo = target === "drop" ? change(setDropSeo) : change(setStoreSeo);
  const editAmbassador = change(setAmbassador);
  const editLimited = change(setLimited);
  // The film band and the word tapes, like the hero, belong to the layout picked in "Edit content for".
  const film = target === "drop" ? dropFilm : storeFilm;
  const editFilm = target === "drop" ? change(setDropFilm) : change(setStoreFilm);
  const intro = target === "drop" ? dropIntro : storeIntro;
  const editIntro = target === "drop" ? change(setDropIntro) : change(setStoreIntro);
  const tapes = target === "drop" ? dropTapes : storeTapes;
  const editTapes = target === "drop" ? change(setDropTapes) : change(setStoreTapes);
  const lookbook = target === "drop" ? dropLookbook : storeLookbook;
  const editLookbook = target === "drop" ? change(setDropLookbook) : change(setStoreLookbook);

  async function save() {
    if (!view) return;
    setSaving(true);
    try {
      await adminApi("/api/admin/homepage", { method: "PUT", body: { revision: view.revision, layout, hero: storeHero, campaign, seo: storeSeo, ambassador, limited, film: storeFilm, intro: storeIntro, marquee: storeTapes, lookbook: storeLookbook, drop: { hero: dropHero, seo: dropSeo, spotlights, points, film: dropFilm, intro: dropIntro, marquee: dropTapes, lookbook: dropLookbook } } });
      notify("success", "Homepage saved — the store shows it within a few seconds");
      reload();
    } catch (e) {
      notify("error", errText(e, "Couldn't save."));
    } finally {
      setSaving(false);
    }
  }

  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!view) return <div className="h-64 animate-pulse rounded-xl bg-muted" aria-busy="true" />;
  const heroBuiltIn = target === "drop" ? view.builtIn.drop.hero : view.builtIn.hero;
  const seoBuiltIn = target === "drop" ? view.builtIn.drop.seo : view.builtIn.seo;
  const slides = hero ?? heroBuiltIn;
  const filmBuiltIn = target === "drop" ? view.builtIn.drop.film : view.builtIn.film;
  const introBuiltIn = target === "drop" ? view.builtIn.drop.intro : view.builtIn.intro;
  const tapesBuiltIn = target === "drop" ? view.builtIn.drop.marquee : view.builtIn.marquee;
  const lookbookBuiltIn = target === "drop" ? view.builtIn.drop.lookbook : view.builtIn.lookbook;
  const layoutName = target === "drop" ? " (exclusive drop)" : " (full store)";

  return (
    <div className="space-y-5 pb-20">
      <PageHeader title="Homepage" description="The intro film at the top, the hero carousel, the word tapes under it, the film band, the brand-ambassador and limited-edition sections, the campaign band and the SEO links on the home page. Categories on the homepage are set in Categories → Homepage category rail." />

      {/* ── Landing page layout ── */}
      <Card title="Landing page layout">
        <p className="mb-3 text-sm text-muted-foreground">
          The choice made here wins. With <b>Follow the environment</b>, the server&apos;s <code className="rounded bg-muted px-1">LANDING_LAYOUT</code> decides
          {view.envLayout ? <> — it is set to <b>{view.envLayout === "drop" ? "Exclusive drop" : "Full store"}</b></> : " — it isn't set, so the full store shows"}.
        </p>
        <div role="radiogroup" aria-label="Landing page layout" className="grid gap-3 lg:grid-cols-3">
          {(
            [
              ["store", "Full store", "The full catalogue homepage: categories, offers, trending, new arrivals and more."],
              ["drop", "Exclusive drop", "For a few signed, limited pieces: hero, ambassador, a big spotlight per piece with colours and Add to bag, why it's exclusive, the limited-edition finale."],
              [null, "Follow the environment", `No choice here: LANDING_LAYOUT decides (now: ${view.envLayout === "drop" ? "Exclusive drop" : view.envLayout === "store" ? "Full store" : "not set → Full store"}).`],
            ] as const
          ).map(([value, label, help]) => (
            <button
              key={value ?? "env"}
              type="button"
              role="radio"
              aria-checked={layout === value}
              disabled={!canEdit}
              onClick={() => {
                editLayout(value);
                setTarget(value ?? view.envLayout ?? "store");
              }}
              className={cn(
                "rounded-lg border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed",
                layout === value ? "border-primary bg-accent" : "border-border hover:bg-accent/50",
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">{label}</span>
                {(view.content.layout ?? null) === value ? <StatusBadge status="live" tone="success" label={value === null ? `Live now · ${view.liveLayout === "drop" ? "drop" : "full store"}` : "Live now"} /> : layout === value ? <StatusBadge status="pending" tone="pending" label="Live after save" /> : null}
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">{help}</span>
            </button>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <span className="text-sm text-muted-foreground">Edit the intro film, hero, word tapes, film band and SEO block of:</span>
          {(["store", "drop"] as const).map((t) => (
            <AButton key={t} size="sm" variant={target === t ? "default" : "outline"} aria-pressed={target === t} onClick={() => setTarget(t)}>
              {t === "store" ? "Full store" : "Exclusive drop"}
            </AButton>
          ))}
          <span className="text-xs text-muted-foreground">The ambassador, limited-edition and campaign sections are shared by both.</span>
        </div>
      </Card>

      {/* ── Intro film (top of the page) ── */}
      <Card
        title={`Intro film${layoutName}`}
        action={
          canEdit ? (
            intro === null ? (
              <AButton size="sm" onClick={() => editIntro({ ...introBuiltIn })}>
                Customise
              </AButton>
            ) : (
              <AButton size="sm" variant="ghost" onClick={() => editIntro(null)}>
                Use built-in
              </AButton>
            )
          ) : undefined
        }
      >
        <p className="mb-3 text-sm text-muted-foreground">
          A muted film at the very top of the page, above the hero carousel. Its still shows at once; the film starts after the page has loaded (not for visitors who turned off motion or use Data-Saver, unless they press play).
          {intro === null ? (introBuiltIn.enabled ? ` Showing the built-in film: ${introBuiltIn.film}.` : " Off in the built-in page.") : ""}
        </p>
        {intro !== null ? <FilmFields value={intro} onChange={editIntro} films={view.films} disabled={!canEdit} where="intro" /> : null}
      </Card>

      {/* ── Hero ── */}
      <Card
        title={`Hero carousel${target === "drop" ? " (exclusive drop)" : " (full store)"} · ${slides.length} slide${slides.length === 1 ? "" : "s"}`}
        action={
          canEdit ? (
            hero === null ? (
              <AButton size="sm" onClick={() => editHero(heroBuiltIn.map((s) => ({ ...s })))}>
                Customise
              </AButton>
            ) : (
              <div className="flex gap-2">
                <Confirm trigger={<AButton size="sm" variant="ghost">Use built-in</AButton>} title="Go back to the built-in slides?" description="Your slides are removed from the editor. Nothing changes on the store until you save." confirmLabel="Use built-in" onConfirm={() => editHero(null)} />
                <AButton size="sm" variant="outline" disabled={hero.length >= view.limits.slides} onClick={() => setEditing({ index: null, slide: blankSlide(hero.length + 1) })}>
                  <AIcon icon={Add01Icon} /> Add slide
                </AButton>
              </div>
            )
          ) : undefined
        }
      >
        <p className="mb-3 text-sm text-muted-foreground">
          {hero === null ? "Showing the built-in slides. Customise to change the text, images, links and order." : `Up to ${view.limits.slides} slides, shown in this order. Switched-off slides stay here but don't show.`}
        </p>
        <ul className="divide-y divide-border">
          {slides.map((s, i) => (
            <li key={s.id} className="flex items-center gap-3 py-2.5">
              <Preview src={s.desktopImage ?? s.mobileImage} className="h-12 w-20" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{s.headline.join(" ")}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {s.kicker ? `${s.kicker} · ` : ""}
                  {s.cta.label} → {s.cta.href}
                  {s.devices ? ` · ${s.devices[0]} only` : ""}
                  {s.startsAt || s.endsAt ? " · scheduled" : ""}
                </p>
              </div>
              {hero !== null && canEdit ? (
                <div className="flex items-center">
                  <label className="mr-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <input type="checkbox" checked={s.enabled} aria-label={`Show slide “${s.headline.join(" ")}”`} onChange={(e) => editHero(hero.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)))} className="h-4 w-4" />
                    <span className="hidden sm:inline">Show</span>
                  </label>
                  <IconButton icon={ArrowUp01Icon} label="Move slide up" disabled={i === 0} onClick={() => editHero(move(hero, i, -1))} />
                  <IconButton icon={ArrowDown01Icon} label="Move slide down" disabled={i === hero.length - 1} onClick={() => editHero(move(hero, i, 1))} />
                  <IconButton icon={PencilEdit02Icon} label="Edit slide" onClick={() => setEditing({ index: i, slide: { ...s } })} />
                  <Confirm trigger={<IconButton icon={Delete02Icon} tone="danger" label="Remove slide" />} title="Remove this slide?" description="Nothing changes on the store until you save." confirmLabel="Remove" destructive onConfirm={() => editHero(hero.filter((_, j) => j !== i))} />
                </div>
              ) : (
                <StatusBadge status="built-in" tone="neutral" label="Built-in" />
              )}
            </li>
          ))}
        </ul>
      </Card>

      {/* ── Word tapes under the hero ── */}
      <Card
        title={`Word tapes under the hero${layoutName}`}
        action={
          canEdit ? (
            tapes === null ? (
              <AButton size="sm" onClick={() => editTapes({ ...tapesBuiltIn, front: [...tapesBuiltIn.front], back: [...tapesBuiltIn.back] })}>
                Customise
              </AButton>
            ) : (
              <AButton size="sm" variant="ghost" onClick={() => editTapes(null)}>
                Use built-in
              </AButton>
            )
          ) : undefined
        }
      >
        <p className="mb-3 text-sm text-muted-foreground">
          Two crossed tapes right under the hero, running opposite ways: a yellow one in front and a black one behind.
          {tapes === null ? ` Showing the built-in words: ${tapesBuiltIn.front.join(" · ")} / ${tapesBuiltIn.back.join(" · ")}.` : ""}
        </p>
        {tapes !== null ? <TapesFields key={target} value={tapes} onChange={editTapes} drop={target === "drop"} limits={view.limits} disabled={!canEdit} /> : null}
      </Card>

      {/* ── Film band ── */}
      <Card
        title={`Film band${layoutName}`}
        action={
          canEdit ? (
            film === null ? (
              <AButton size="sm" onClick={() => editFilm({ ...filmBuiltIn })}>
                Customise
              </AButton>
            ) : (
              <AButton size="sm" variant="ghost" onClick={() => editFilm(null)}>
                Use built-in
              </AButton>
            )
          ) : undefined
        }
      >
        <p className="mb-3 text-sm text-muted-foreground">
          A black band with a short muted film that plays while it is on screen (the page loads only its still). Full store: after New arrivals. Exclusive drop: between the first two pieces.
          {film === null ? ` Showing the built-in band: ${filmBuiltIn.film}${filmBuiltIn.cta ? ` with “${filmBuiltIn.cta.label}” → ${filmBuiltIn.cta.href}` : ""}.` : ""}
        </p>
        {film !== null ? <FilmFields value={film} onChange={editFilm} films={view.films} disabled={!canEdit} /> : null}
      </Card>

      {/* ── Runway lookbook ── */}
      <Card
        title={`Runway lookbook${layoutName}`}
        action={
          canEdit ? (
            lookbook === null ? (
              <AButton size="sm" onClick={() => editLookbook({ ...lookbookBuiltIn, looks: lookbookBuiltIn.looks.map((l) => ({ ...l, productIds: [...l.productIds] })) })}>
                Customise
              </AButton>
            ) : (
              <AButton size="sm" variant="ghost" onClick={() => editLookbook(null)}>
                Use built-in
              </AButton>
            )
          ) : undefined
        }
      >
        <p className="mb-3 text-sm text-muted-foreground">
          A pinned runway: your cut-out looks queue up in depth and scrolling walks the next one forward. The rail beside the stage (desktop) shows the pieces of the front look — each card links to the product, with its live price and a wishlist heart. Full store: after New arrivals. Exclusive drop: after &ldquo;Why it&apos;s exclusive&rdquo;.
          {lookbook === null
            ? ` Showing the built-in demo (${lookbookBuiltIn.looks.length} placeholder looks; the rail borrows ${target === "drop" ? "the drop's pieces" : "pieces from the catalogue"}) — customise it before launch.`
            : ""}
        </p>
        {lookbook !== null ? (
          <LookbookFields key={target} value={lookbook} onChange={editLookbook} builtIns={view.lookbookImages} stock={view.stock} stats={view.lookbookStats.places[target] ?? []} statsSince={view.lookbookStats.since} afterOptions={view.lookbookAfter[target]} library={view.library} films={view.films} titles={titles} onTitles={(t) => setTitles((x) => ({ ...x, ...t }))} limits={view.limits} disabled={!canEdit} />
        ) : null}
      </Card>

      {target === "drop" ? (
        <>
          <Card
            title={`Product spotlights (exclusive drop) · ${(spotlights ?? view.builtIn.drop.spotlights).length}`}
            action={
              canEdit ? (
                spotlights === null ? (
                  <AButton size="sm" onClick={() => editSpotlights(view.builtIn.drop.spotlights.map((x) => ({ ...x })))}>
                    Customise
                  </AButton>
                ) : (
                  <div className="flex gap-2">
                    <AButton size="sm" variant="ghost" onClick={() => editSpotlights(null)}>
                      Use built-in
                    </AButton>
                    <AButton size="sm" variant="ghost" asChild>
                      <a href="/admin/catalog/new" target="_blank" rel="noopener">
                        New product ↗
                      </a>
                    </AButton>
                    <AButton size="sm" variant="outline" disabled={spotlights.length >= view.limits.spotlights} onClick={() => editSpotlights([...spotlights, { lead: `Piece ${String(spotlights.length + 1).padStart(2, "0")}`, title: "", productId: "", details: [], signedBy: null, editionSize: null, reverse: spotlights.length % 2 === 1 }])}>
                      <AIcon icon={Add01Icon} /> Add spotlight
                    </AButton>
                  </div>
                )
              ) : undefined
            }
          >
            <p className="mb-3 text-sm text-muted-foreground">
              One big section per piece (up to {view.limits.spotlights}): its photos, price, colour swatches, sizes and Add to bag. Pick any colour of a style — every colour of it shows as a swatch. A new piece: create it with <b>New product</b>, then <b>Add spotlight</b> and pick it. Stock is changed in Inventory (audited); each spotlight shows it live.
              {spotlights === null ? " Showing the built-in demo (the store's hoodie and a tee) — customise it and pick your products." : ""}
            </p>
            {spotlights !== null ? (
              <div className="space-y-4">
                {spotlights.map((sp, i) => (
                  <SpotlightFields
                    key={i}
                    index={i}
                    count={spotlights.length}
                    value={sp}
                    titles={titles}
                    onTitles={(t) => setTitles((x) => ({ ...x, ...t }))}
                    stock={sp.productId ? view.stock[sp.productId] : undefined}
                    onStockChanged={refreshStock}
                    maxDetails={view.limits.spotlightDetails}
                    editionMax={view.limits.editionMax}
                    disabled={!canEdit}
                    onChange={(v) => editSpotlights(spotlights.map((x, j) => (j === i ? v : x)))}
                    onMove={(d) => editSpotlights(move(spotlights, i, d))}
                    onRemove={() => editSpotlights(spotlights.filter((_, j) => j !== i))}
                  />
                ))}
              </div>
            ) : null}
          </Card>

          <Card
            title="Why it's exclusive (exclusive drop)"
            action={
              canEdit ? (
                points === null ? (
                  <AButton size="sm" onClick={() => editPoints({ ...view.builtIn.drop.points, points: view.builtIn.drop.points.points.map((x) => ({ ...x })) })}>
                    Customise
                  </AButton>
                ) : (
                  <AButton size="sm" variant="ghost" onClick={() => editPoints(null)}>
                    Use built-in
                  </AButton>
                )
              ) : undefined
            }
          >
            {points === null ? (
              <p className="text-sm text-muted-foreground">Showing the built-in points: {view.builtIn.drop.points.points.map((x) => x.title).join(" · ")}.</p>
            ) : (
              <PointsFields value={points} onChange={editPoints} max={view.limits.points} disabled={!canEdit} />
            )}
          </Card>
        </>
      ) : null}

      {/* ── Brand ambassador exclusives ── */}
      <Card
        title="Brand ambassador — signed exclusives"
        action={
          canEdit ? (
            ambassador === null ? (
              <AButton size="sm" onClick={() => editAmbassador({ ...view.builtIn.ambassador })}>
                Customise
              </AButton>
            ) : (
              <AButton size="sm" variant="ghost" onClick={() => editAmbassador(null)}>
                Use built-in
              </AButton>
            )
          ) : undefined
        }
      >
        <p className="mb-3 text-sm text-muted-foreground">
          A full-screen band below the categories: your ambassador&apos;s photo, two giant headline lines that sweep in from both sides, and the signed pieces you pick.
          {ambassador === null ? " Showing the built-in demo (the mascot) — customise it before launch." : ""}
        </p>
        {ambassador !== null ? (
          <AmbassadorFields value={ambassador} onChange={editAmbassador} builtIns={view.builtInImages} titles={titles} onTitles={(t) => setTitles((x) => ({ ...x, ...t }))} max={view.limits.ambassadorProducts} disabled={!canEdit} />
        ) : null}
      </Card>

      {/* ── Limited edition ── */}
      <Card
        title="Limited edition drop"
        action={
          canEdit ? (
            limited === null ? (
              <AButton size="sm" onClick={() => editLimited({ ...view.builtIn.limited })}>
                Customise
              </AButton>
            ) : (
              <AButton size="sm" variant="ghost" onClick={() => editLimited(null)}>
                Use built-in
              </AButton>
            )
          ) : undefined
        }
      >
        <p className="mb-3 text-sm text-muted-foreground">
          The pinned, full-screen yellow section near the bottom of the page: line 1 behind the art, line 2 in front, a cut-out with sparks and the call to action. &ldquo;Pieces left&rdquo; is the real stock of the picked products.
          {limited === null ? " Showing the built-in demo — customise it before launch." : ""}
        </p>
        {limited !== null ? (
          <LimitedFields value={limited} onChange={editLimited} builtIns={view.builtInImages} titles={titles} onTitles={(t) => setTitles((x) => ({ ...x, ...t }))} max={view.limits.limitedProducts} editionMax={view.limits.editionMax} disabled={!canEdit} />
        ) : null}
      </Card>

      {/* ── Campaign band ── */}
      <Card
        title="Campaign band"
        action={
          canEdit ? (
            campaign === null ? (
              <AButton size="sm" onClick={() => editCampaign({ ...view.builtIn.campaign })}>
                Customise
              </AButton>
            ) : (
              <AButton size="sm" variant="ghost" onClick={() => editCampaign(null)}>
                Use built-in
              </AButton>
            )
          ) : undefined
        }
      >
        {campaign === null ? (
          <div className="flex items-center gap-3">
            <Preview src={view.builtIn.campaign.image} className="h-20 w-16" />
            <p className="text-sm text-muted-foreground">
              Showing the built-in band: <b className="text-foreground">{view.builtIn.campaign.headline.join(" ")}</b> → {view.builtIn.campaign.cta.href}
            </p>
          </div>
        ) : (
          <CampaignFields value={campaign} onChange={editCampaign} builtIns={view.builtInImages} disabled={!canEdit} />
        )}
      </Card>

      {/* ── SEO block ── */}
      <Card
        title={`SEO block${target === "drop" ? " (exclusive drop)" : " (full store)"}`}
        action={
          canEdit ? (
            seo === null ? (
              <AButton size="sm" onClick={() => editSeo({ ...seoBuiltIn })}>
                Customise
              </AButton>
            ) : (
              <AButton size="sm" variant="ghost" onClick={() => editSeo(null)}>
                Use built-in
              </AButton>
            )
          ) : undefined
        }
      >
        {seo === null ? (
          <p className="text-sm text-muted-foreground">
            Showing the built-in block: {seoBuiltIn.groups.map((g) => `${g.title} (${g.links.length} links)`).join(", ")} and {seoBuiltIn.text.length} paragraphs.
          </p>
        ) : (
          <SeoFields key={target} value={seo} onChange={editSeo} limits={view.limits} disabled={!canEdit} />
        )}
      </Card>

      {dirty && canEdit ? (
        <div className="fixed inset-x-0 bottom-16 z-40 px-4 md:bottom-4 md:left-auto md:right-6 md:px-0">
          <div className="mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-lg">
            <span className="text-sm">Unsaved changes</span>
            <div className="flex gap-2">
              <AButton size="sm" variant="outline" disabled={saving} onClick={reload}>
                Discard
              </AButton>
              <AButton size="sm" disabled={saving} onClick={() => void save()}>
                {saving ? "Saving…" : "Save changes"}
              </AButton>
            </div>
          </div>
        </div>
      ) : null}

      {editing ? (
        <SlideDialog
          key={editing.slide.id}
          initial={editing.slide}
          builtIns={view.builtInImages}
          isNew={editing.index === null}
          onClose={() => setEditing(null)}
          onSave={(s) => {
            const list = hero ?? [];
            editHero(editing.index === null ? [...list, s] : list.map((x, j) => (j === editing.index ? s : x)));
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

// ── Hero slide dialog ────────────────────────────────────────────────────────────────────────────

function SlideDialog({ initial, builtIns, isNew, onClose, onSave }: { initial: StoredHeroSlide; builtIns: string[]; isNew: boolean; onClose: () => void; onSave: (s: StoredHeroSlide) => void }) {
  const id = useId();
  const [s, setS] = useState(initial);
  const [headline, setHeadline] = useState(initial.headline.join("\n"));
  const set = (patch: Partial<StoredHeroSlide>) => setS((x) => ({ ...x, ...patch }));
  const devices = s.devices ? s.devices[0] : "both";
  const heroImages = builtIns.filter((b) => b.includes("/hero-"));
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={isNew ? "Add hero slide" : "Edit hero slide"}
      description="The server checks every field when you save the page."
      submitLabel="Done"
      onSubmit={() => {
        const lines = headline.split("\n").map((l) => l.trim()).filter(Boolean);
        if (lines.length === 0) return notify("error", "Write a headline.");
        onSave({ ...s, headline: lines });
      }}
    >
      <Field id={`${id}-k`} label="Small line above the headline" help="e.g. Winter drop · 2026 (optional, up to 60 characters)">
        <AInput id={`${id}-k`} value={s.kicker} maxLength={60} onChange={(e) => set({ kicker: e.target.value })} />
      </Field>
      <Field id={`${id}-h`} label="Headline" help="One line per row, 1–3 rows, up to 24 characters each. Shown very large.">
        <ATextarea id={`${id}-h`} rows={3} value={headline} onChange={(e) => setHeadline(e.target.value)} />
      </Field>
      <Field id={`${id}-s`} label="Text under the headline" help="Optional, up to 160 characters.">
        <AInput id={`${id}-s`} value={s.subline} maxLength={160} onChange={(e) => set({ subline: e.target.value })} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`${id}-cl`} label="Button text">
          <AInput id={`${id}-cl`} value={s.cta.label} maxLength={30} onChange={(e) => set({ cta: { ...s.cta, label: e.target.value } })} />
        </Field>
        <Field id={`${id}-ch`} label="Button link" help="A page on this store, e.g. /collections/new-in">
          <AInput id={`${id}-ch`} value={s.cta.href} maxLength={200} onChange={(e) => set({ cta: { ...s.cta, href: e.target.value } })} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`${id}-t`} label="Headline colour">
          <ASelect label="Headline colour" className="w-full" value={s.textTone} onValueChange={(v) => set({ textTone: v as StoredHeroSlide["textTone"] })} options={[{ value: "volt", label: "Volt (brand green)" }, { value: "white", label: "White" }]} />
        </Field>
        <Field id={`${id}-f`} label="Background colour" help="Behind the image while it loads.">
          <input id={`${id}-f`} type="color" value={s.fill} onChange={(e) => set({ fill: e.target.value })} className="h-9 w-full cursor-pointer rounded-md border border-input bg-background p-1" />
        </Field>
      </div>
      <ImagePicker id={`${id}-d`} label="Desktop image" value={s.desktopImage} onChange={(v) => set({ desktopImage: v })} builtIns={heroImages} allowNone aspect="h-12 w-24" help="Wide, about 16:7 (e.g. 1920 × 840). Text sits on the left — keep that side calm." />
      <ImagePicker id={`${id}-m`} label="Mobile image" value={s.mobileImage} onChange={(v) => set({ mobileImage: v })} builtIns={heroImages} allowNone aspect="h-16 w-12" help="Tall, about 4:5 (e.g. 1080 × 1350). Empty = the desktop image is used." />
      <Field id={`${id}-a`} label="Image description (alt text)" help="Required with an image. Describes it for screen readers and search engines.">
        <AInput id={`${id}-a`} value={s.alt} maxLength={140} onChange={(e) => set({ alt: e.target.value })} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id={`${id}-dv`} label="Show on">
          <ASelect label="Show on" className="w-full" value={devices} onValueChange={(v) => set({ devices: v === "both" ? undefined : [v as "mobile" | "desktop"] })} options={[{ value: "both", label: "Mobile + desktop" }, { value: "mobile", label: "Mobile only" }, { value: "desktop", label: "Desktop only" }]} />
        </Field>
        <Field id={`${id}-st`} label="Starts (optional)">
          <AInput id={`${id}-st`} type="datetime-local" value={toLocalInput(s.startsAt)} onChange={(e) => set({ startsAt: fromLocalInput(e.target.value) })} />
        </Field>
        <Field id={`${id}-en`} label="Ends (optional)">
          <AInput id={`${id}-en`} type="datetime-local" value={toLocalInput(s.endsAt)} onChange={(e) => set({ endsAt: fromLocalInput(e.target.value) })} />
        </Field>
      </div>
      <Check id={`${id}-on`} checked={s.enabled} onChange={(v) => set({ enabled: v })} label="Show this slide" />
    </FormDialog>
  );
}

// ── Campaign band fields ─────────────────────────────────────────────────────────────────────────

function CampaignFields({ value, onChange, builtIns, disabled }: { value: StoredCampaign; onChange: (v: StoredCampaign) => void; builtIns: string[]; disabled: boolean }) {
  const id = useId();
  const set = (patch: Partial<StoredCampaign>) => onChange({ ...value, ...patch });
  return (
    <fieldset disabled={disabled} className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <Check id={`${id}-on`} checked={value.enabled} onChange={(v) => set({ enabled: v })} label="Show the campaign band on the homepage" />
        <Field id={`${id}-k`} label="Small line" help="e.g. The Pack (optional)">
          <AInput id={`${id}-k`} value={value.kicker} maxLength={40} onChange={(e) => set({ kicker: e.target.value })} />
        </Field>
        <Field id={`${id}-h`} label="Headline" help="One line per row, 1–3 rows, up to 28 characters each.">
          <ATextarea id={`${id}-h`} rows={3} value={value.headline.join("\n")} onChange={(e) => set({ headline: e.target.value.split("\n") })} onBlur={() => set({ headline: value.headline.map((l) => l.trim()).filter(Boolean) })} />
        </Field>
        <Field id={`${id}-t`} label="Text" help="Up to 240 characters.">
          <ATextarea id={`${id}-t`} rows={3} value={value.text} maxLength={240} onChange={(e) => set({ text: e.target.value })} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`${id}-cl`} label="Button text">
            <AInput id={`${id}-cl`} value={value.cta.label} maxLength={30} onChange={(e) => set({ cta: { ...value.cta, label: e.target.value } })} />
          </Field>
          <Field id={`${id}-ch`} label="Button link" help="A page on this store, e.g. /about">
            <AInput id={`${id}-ch`} value={value.cta.href} maxLength={200} onChange={(e) => set({ cta: { ...value.cta, href: e.target.value } })} />
          </Field>
        </div>
      </div>
      <div className="space-y-4">
        <ImagePicker id={`${id}-i`} label="Image" value={value.image} onChange={(v) => v && set({ image: v })} builtIns={builtIns.filter((b) => !b.includes("/hero-"))} allowNone={false} aspect="h-24 w-20" help="Portrait, about 4:5. Shown beside the text on desktop, above it on mobile." />
        <Field id={`${id}-a`} label="Image description (alt text)">
          <AInput id={`${id}-a`} value={value.alt} maxLength={140} onChange={(e) => set({ alt: e.target.value })} />
        </Field>
        <div className="space-y-1.5">
          <Check id={`${id}-bgon`} checked={value.bg !== null} onChange={(v) => set({ bg: v ? "#565055" : null })} label="Panel colour behind the image" />
          {value.bg !== null ? <input aria-label="Panel colour" type="color" value={value.bg} onChange={(e) => set({ bg: e.target.value })} className="h-9 w-full cursor-pointer rounded-md border border-input bg-background p-1" /> : null}
        </div>
      </div>
    </fieldset>
  );
}

// ── SEO block fields ─────────────────────────────────────────────────────────────────────────────

/** Links as text: one per row, "Label | /path". */
const linksToText = (links: { label: string; href: string }[]) => links.map((l) => `${l.label} | ${l.href}`).join("\n");
const textToLinks = (t: string) =>
  t
    .split("\n")
    .map((row) => row.trim())
    .filter(Boolean)
    .map((row) => {
      const i = row.lastIndexOf("|");
      return i < 0 ? { label: row, href: "" } : { label: row.slice(0, i).trim(), href: row.slice(i + 1).trim() };
    });

function SeoFields({ value, onChange, limits, disabled }: { value: StoredSeo; onChange: (v: StoredSeo) => void; limits: View["limits"]; disabled: boolean }) {
  const id = useId();
  const set = (patch: Partial<StoredSeo>) => onChange({ ...value, ...patch });
  // Text areas keep the admin's typing as is; the structure is rebuilt from them.
  const [groupText, setGroupText] = useState(() => value.groups.map((g) => linksToText(g.links)));
  const [paras, setParas] = useState(() => value.text.join("\n\n"));
  return (
    <fieldset disabled={disabled} className="space-y-4">
      <Field id={`${id}-h`} label="Heading">
        <AInput id={`${id}-h`} value={value.heading} maxLength={80} onChange={(e) => set({ heading: e.target.value })} />
      </Field>
      <div className="grid gap-4 lg:grid-cols-2">
        {value.groups.map((g, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Field id={`${id}-g${i}`} label={`Link group ${i + 1} title`}>
                  <AInput id={`${id}-g${i}`} value={g.title} maxLength={40} onChange={(e) => set({ groups: value.groups.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} />
                </Field>
              </div>
              <IconButton
                icon={Delete02Icon}
                tone="danger"
                label={`Remove link group ${g.title || i + 1}`}
                onClick={() => {
                  setGroupText(groupText.filter((_, j) => j !== i));
                  set({ groups: value.groups.filter((_, j) => j !== i) });
                }}
              />
            </div>
            <Field id={`${id}-l${i}`} label="Links" help={`One per row: Text | /link-on-this-store (up to ${limits.seoLinks}). e.g. Baggy jeans | /men/jeans/baggy or Linen shirt | /search?q=linen+shirt`}>
              <ATextarea
                id={`${id}-l${i}`}
                rows={8}
                value={groupText[i] ?? ""}
                onChange={(e) => {
                  setGroupText(groupText.map((t, j) => (j === i ? e.target.value : t)));
                  set({ groups: value.groups.map((x, j) => (j === i ? { ...x, links: textToLinks(e.target.value) } : x)) });
                }}
                className="font-mono text-xs"
              />
            </Field>
          </div>
        ))}
      </div>
      {value.groups.length < limits.seoGroups ? (
        <AButton
          size="sm"
          variant="outline"
          onClick={() => {
            setGroupText([...groupText, ""]);
            set({ groups: [...value.groups, { title: "", links: [] }] });
          }}
        >
          <AIcon icon={Add01Icon} /> Add link group
        </AButton>
      ) : null}
      <Field id={`${id}-p`} label="Paragraphs" help={`Up to ${limits.seoParagraphs} paragraphs, 20–600 characters each. Leave an empty line between paragraphs.`}>
        <ATextarea
          id={`${id}-p`}
          rows={7}
          value={paras}
          onChange={(e) => {
            setParas(e.target.value);
            set({ text: e.target.value.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean) });
          }}
        />
      </Field>
    </fieldset>
  );
}

// ── Brand ambassador fields ──────────────────────────────────────────────────────────────────────

function BigLines({ id, line1, line2, onChange }: { id: string; line1: string; line2: string; onChange: (l1: string, l2: string) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field id={`${id}-l1`} label="Headline line 1" help="Up to 16 characters. Shown very large; sweeps in from the left.">
        <AInput id={`${id}-l1`} value={line1} maxLength={16} onChange={(e) => onChange(e.target.value, line2)} />
      </Field>
      <Field id={`${id}-l2`} label="Headline line 2" help="Up to 16 characters. Sweeps in from the right.">
        <AInput id={`${id}-l2`} value={line2} maxLength={16} onChange={(e) => onChange(line1, e.target.value)} />
      </Field>
    </div>
  );
}

function CtaFields({ id, value, onChange, help }: { id: string; value: { label: string; href: string }; onChange: (v: { label: string; href: string }) => void; help: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field id={`${id}-cl`} label="Button text">
        <AInput id={`${id}-cl`} value={value.label} maxLength={30} onChange={(e) => onChange({ ...value, label: e.target.value })} />
      </Field>
      <Field id={`${id}-ch`} label="Button link" help={help}>
        <AInput id={`${id}-ch`} value={value.href} maxLength={200} onChange={(e) => onChange({ ...value, href: e.target.value })} />
      </Field>
    </div>
  );
}

function AmbassadorFields({ value, onChange, builtIns, titles, onTitles, max, disabled }: { value: StoredAmbassador; onChange: (v: StoredAmbassador) => void; builtIns: string[]; titles: Record<string, string>; onTitles: (t: Record<string, string>) => void; max: number; disabled: boolean }) {
  const id = useId();
  const set = (patch: Partial<StoredAmbassador>) => onChange({ ...value, ...patch });
  return (
    <fieldset disabled={disabled} className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <Check id={`${id}-on`} checked={value.enabled} onChange={(v) => set({ enabled: v })} label="Show this section on the homepage" />
        <Field id={`${id}-n`} label="Ambassador's name" help='Shown as "Hand-signed by …" and on every signed piece.'>
          <AInput id={`${id}-n`} value={value.ambassadorName} maxLength={40} onChange={(e) => set({ ambassadorName: e.target.value })} />
        </Field>
        <Field id={`${id}-e`} label="Small line above" help="e.g. Brand ambassador · Signed collection (optional, up to 50)">
          <AInput id={`${id}-e`} value={value.eyebrow} maxLength={50} onChange={(e) => set({ eyebrow: e.target.value })} />
        </Field>
        <BigLines id={id} line1={value.line1} line2={value.line2} onChange={(line1, line2) => set({ line1, line2 })} />
        <Field id={`${id}-t`} label="Text" help="Up to 240 characters.">
          <ATextarea id={`${id}-t`} rows={3} value={value.text} maxLength={240} onChange={(e) => set({ text: e.target.value })} />
        </Field>
        <CtaFields id={id} value={value.cta} onChange={(cta) => set({ cta })} help="A page on this store, e.g. /collections/signed" />
      </div>
      <div className="space-y-4">
        <ImagePicker id={`${id}-d`} label="Desktop photo" value={value.desktopImage} onChange={(v) => v && set({ desktopImage: v })} builtIns={builtIns} allowNone={false} aspect="h-12 w-24" help="Wide, about 16:7 (e.g. 1920 × 840), the ambassador on the right half — the text sits on the left." />
        <ImagePicker id={`${id}-m`} label="Mobile photo" value={value.mobileImage} onChange={(v) => v && set({ mobileImage: v })} builtIns={builtIns} allowNone={false} aspect="h-16 w-12" help="Tall, about 4:5 (e.g. 1080 × 1350), the ambassador in the lower half." />
        <Field id={`${id}-a`} label="Photo description (alt text)">
          <AInput id={`${id}-a`} value={value.alt} maxLength={140} onChange={(e) => set({ alt: e.target.value })} />
        </Field>
        <div className="space-y-1.5">
          <ALabel>Signed pieces (up to {max})</ALabel>
          <ProductPicker ids={value.productIds} titles={titles} onTitles={onTitles} onChange={(productIds) => set({ productIds })} max={max} />
          <p className="text-xs text-muted-foreground">Their price, stock and photos come from the product. Set the high price on the product itself.</p>
        </div>
      </div>
    </fieldset>
  );
}

// ── Limited edition fields ───────────────────────────────────────────────────────────────────────

function LimitedFields({ value, onChange, builtIns, titles, onTitles, max, editionMax, disabled }: { value: StoredLimited; onChange: (v: StoredLimited) => void; builtIns: string[]; titles: Record<string, string>; onTitles: (t: Record<string, string>) => void; max: number; editionMax: number; disabled: boolean }) {
  const id = useId();
  const set = (patch: Partial<StoredLimited>) => onChange({ ...value, ...patch });
  return (
    <fieldset disabled={disabled} className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <Check id={`${id}-on`} checked={value.enabled} onChange={(v) => set({ enabled: v })} label="Show this section on the homepage" />
        <Field id={`${id}-e`} label="Small line" help="e.g. Limited edition · Numbered & signed (optional, up to 50)">
          <AInput id={`${id}-e`} value={value.eyebrow} maxLength={50} onChange={(e) => set({ eyebrow: e.target.value })} />
        </Field>
        <BigLines id={id} line1={value.line1} line2={value.line2} onChange={(line1, line2) => set({ line1, line2 })} />
        <Field id={`${id}-t`} label="Text" help="Up to 240 characters.">
          <ATextarea id={`${id}-t`} rows={3} value={value.text} maxLength={240} onChange={(e) => set({ text: e.target.value })} />
        </Field>
        <Field id={`${id}-s`} label="Pieces in the edition (optional)" help={`Shown as "Edition of …" (1–${editionMax.toLocaleString("en-IN")}). Leave empty to hide.`}>
          <AInput id={`${id}-s`} type="number" inputMode="numeric" min={1} max={editionMax} value={value.editionSize ?? ""} onChange={(e) => set({ editionSize: e.target.value === "" ? null : Number(e.target.value) })} />
        </Field>
        <CtaFields id={id} value={value.cta} onChange={(cta) => set({ cta })} help="A page on this store, e.g. /collections/limited" />
      </div>
      <div className="space-y-4">
        <ImagePicker id={`${id}-c`} label="Cut-out (left)" value={value.cutoutImage} onChange={(v) => v && set({ cutoutImage: v })} builtIns={builtIns.filter((b) => !b.includes("/hero-"))} allowNone={false} aspect="h-20 w-16" help="A PNG with a transparent background, e.g. the ambassador holding the piece (portrait, about 4:5)." />
        <Field id={`${id}-ca`} label="Cut-out description (alt text)">
          <AInput id={`${id}-ca`} value={value.cutoutAlt} maxLength={140} onChange={(e) => set({ cutoutAlt: e.target.value })} />
        </Field>
        <ImagePicker id={`${id}-sc`} label="Scene (right, desktop)" value={value.sceneImage} onChange={(v) => v && set({ sceneImage: v })} builtIns={builtIns} allowNone={false} aspect="h-20 w-16" help="A product or campaign photo; it fades into the yellow on its left edge." />
        <ImagePicker id={`${id}-sg`} label="Signature (optional)" value={value.signatureImage ?? null} onChange={(v) => set({ signatureImage: v })} builtIns={[]} allowNone aspect="h-12 w-32" kind="signature" help="The ambassador's real signature, any size, JPEG or PNG (a photo of it on white paper works with Auto-fit). It writes itself on under the button and adds “Signed” to the stamp. Leave empty if the pieces aren't signed." />
        <div className="space-y-1.5">
          <ALabel>Limited pieces (up to {max})</ALabel>
          <ProductPicker ids={value.productIds} titles={titles} onTitles={onTitles} onChange={(productIds) => set({ productIds })} max={max} />
          <p className="text-xs text-muted-foreground">&ldquo;Pieces left&rdquo; adds up their real stock — set the stock to the edition size in Inventory.</p>
        </div>
      </div>
    </fieldset>
  );
}

// ── Runway lookbook fields ───────────────────────────────────────────────────────────────────────

/** LB-A1: the unsaved lookbook in a small stage, stepped with Previous / Next (the store pins it to the page scroll). */
function LookbookPreview({ value, titles, stock }: { value: StoredLookbook; titles: Record<string, string>; stock: Record<string, StyleStock> }) {
  const looks = value.looks.map((l) => ({
    src: l.image,
    alt: l.alt,
    note: l.model ? `Model is ${l.model.height} · wears ${l.model.size}` : null,
    name: l.name || null,
    story: l.story || null,
    href: null,
    products: l.productIds.map((pid, j, all) => {
      const w = pieceWarning(pid, stock[pid]?.colours);
      const step = 1 / Math.max(1, all.length);
      return {
        name: titles[pid] ?? "Picked product",
        price: "Price from the product",
        crop: l.crops?.[pid] ?? (all.length > 1 ? { top: Math.max(0, j * step - 0.06), bottom: Math.min(1, (j + 1) * step + 0.12) } : undefined),
        stock: w.tone === "danger" || w.tone === "warning" ? { label: w.label, tone: w.tone === "danger" ? ("muted" as const) : ("urgent" as const) } : null,
        hotspot: l.hotspots?.[pid] ?? null,
      };
    }),
  }));
  return (
    <div className="space-y-1.5">
      <ALabel>Preview (unsaved)</ALabel>
      <div className={cn("overflow-hidden rounded-lg border border-border", value.theme?.stage === "dark" && "rwl-theme-dark", value.theme?.font === "anton" && "rwl-font-anton")}>
        <RunwayLookbook
          looks={looks}
          mode="step"
          loop={false}
          header={false}
          height="520px"
          title={value.title}
          blurb={value.blurb}
          ctaLabel={value.ctaLabel}
          firstNumber={value.firstNumber}
          rail={value.rail}
          credit={value.credit ?? null}
          fontSrc={value.theme?.font === "anton" ? null : undefined}
          onHotspot={() => {}}
          ariaLabel="Lookbook preview"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Use the arrows (or ← →) to step through the looks. On the store the page scroll moves them, product photos and prices come from the products, and phones get a &ldquo;Pieces&rdquo; button instead of the rail.
      </p>
    </div>
  );
}

/** LB-A2: which slice of the look a piece's card shows when it has no product photo. Sliders + a live crop preview. */
function CropFields({ id, image, label, value, auto, onChange }: { id: string; image: string; label: string; value: LookbookCrop | undefined; auto: LookbookCrop; onChange: (v: LookbookCrop | undefined) => void }) {
  const c = value ?? auto;
  const set = (patch: Partial<LookbookCrop>) => {
    const next = { ...c, ...patch };
    // Keep at least 10% between top and bottom (the server's rule).
    if (next.bottom - next.top < 0.1) return;
    onChange(next);
  };
  const span = Math.max(0.05, c.bottom - c.top);
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <div className="flex gap-3 rounded-md border border-border p-2">
      <div className="relative h-24 w-16 shrink-0 overflow-hidden rounded bg-muted" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- a crop preview of the admin's own image */}
        <img src={image} alt="" className="absolute left-1/2 max-w-none" style={{ height: `${(100 / span).toFixed(2)}%`, top: `${((-c.top / span) * 100).toFixed(2)}%`, transform: `translateX(${(-c.x * 100).toFixed(1)}%)` }} />
      </div>
      <div className="min-w-0 flex-1 space-y-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-medium">{label}</span>
          {value ? (
            <button type="button" className="shrink-0 text-muted-foreground underline" onClick={() => onChange(undefined)}>
              Automatic
            </button>
          ) : (
            <span className="shrink-0 text-muted-foreground">Automatic</span>
          )}
        </div>
        {(
          [
            ["top", "Top", c.top],
            ["bottom", "Bottom", c.bottom],
            ["x", "Left ↔ right", c.x],
          ] as const
        ).map(([k, name, v]) => (
          <label key={k} htmlFor={`${id}-${k}`} className="flex items-center gap-2">
            <span className="w-20 shrink-0 text-muted-foreground">{name}</span>
            <input id={`${id}-${k}`} type="range" min={0} max={1} step={0.01} value={v} onChange={(e) => set({ [k]: Number(e.target.value) })} className="min-w-0 flex-1 accent-[hsl(var(--primary))]" aria-valuetext={pct(v)} />
            <span className="w-9 shrink-0 text-right tabular-nums">{pct(v)}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

/** LB-D4: how each look did (consented visitors only). */
function LookStats({ rows, since, looks, firstNumber }: { rows: LookStatsRow[]; since: string | null; looks: StoredLookbook["looks"]; firstNumber: number }) {
  // Counts are kept per look key, so they follow a look when it moves; shown in the current order.
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const shown = looks.flatMap((l, i) => {
    const r = byKey.get(lookKey(l, i));
    return r ? [{ ...r, number: firstNumber + i, name: l.name }] : [];
  });
  return (
    <div className="space-y-1.5">
      <ALabel>How the looks are doing</ALabel>
      {shown.length === 0 ? (
        <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">No visits counted yet. Only visitors who accepted analytics cookies are counted.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                {["Look", "Views", "Piece clicks", "Adds to bag", "Adds per 100 views", "Orders (whole look)", "Saves", "Shares"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} className="border-t border-border tabular-nums">
                  <th scope="row" className="px-3 py-2 text-left font-medium">
                    {r.number}
                    {r.name ? <span className="ml-1 font-normal text-muted-foreground">{r.name}</span> : null}
                  </th>
                  <td className="px-3 py-2">{r.view}</td>
                  <td className="px-3 py-2">{r.piece}</td>
                  <td className="px-3 py-2">{r.add}</td>
                  <td className="px-3 py-2">{r.addRate}</td>
                  <td className="px-3 py-2">{r.order}</td>
                  <td className="px-3 py-2">{r.save}</td>
                  <td className="px-3 py-2">{r.share}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {since ? `Counted since ${new Date(since).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}, ` : ""}only for visitors who accepted analytics cookies; &ldquo;Orders&rdquo; counts placed orders that held every piece of the look. No personal data is kept — just the look and a count. Counts stay with a look when you move it.
      </p>
    </div>
  );
}

/** LB-B7: where a piece's dot sits on the figure. Two sliders + the figure with the dot. */
function HotspotFields({ id, image, label, value, onChange }: { id: string; image: string; label: string; value: LookbookHotspot | undefined; onChange: (v: LookbookHotspot | undefined) => void }) {
  const h = value ?? { x: 0.5, y: 0.4 };
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <div className="flex gap-3 rounded-md border border-border p-2">
      <div className="relative h-28 shrink-0 overflow-hidden rounded bg-muted" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- a preview of the admin's own image */}
        <img src={image} alt="" className="h-full w-auto max-w-none" />
        {value ? <span className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-black shadow" style={{ left: pct(h.x), top: pct(h.y) }} /> : null}
      </div>
      <div className="min-w-0 flex-1 space-y-1.5 text-xs">
        <label htmlFor={`${id}-on`} className="flex items-center gap-2">
          <input id={`${id}-on`} type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? h : undefined)} className="h-4 w-4 accent-[hsl(var(--primary))]" />
          <span className="truncate font-medium">Dot for {label}</span>
        </label>
        {value
          ? (
              [
                ["x", "Left ↔ right", h.x],
                ["y", "Top ↕ bottom", h.y],
              ] as const
            ).map(([k, name, v]) => (
              <label key={k} htmlFor={`${id}-${k}`} className="flex items-center gap-2">
                <span className="w-24 shrink-0 text-muted-foreground">{name}</span>
                <input id={`${id}-${k}`} type="range" min={0} max={1} step={0.01} value={v} onChange={(e) => onChange({ ...h, [k]: Number(e.target.value) })} className="min-w-0 flex-1 accent-[hsl(var(--primary))]" aria-valuetext={pct(v)} />
                <span className="w-9 shrink-0 text-right tabular-nums">{pct(v)}</span>
              </label>
            ))
          : <p className="text-muted-foreground">Tick to put a tappable dot on the figure for this piece.</p>}
      </div>
    </div>
  );
}

/**
 * The lookbook form. `mode="homepage"`: the homepage card (place on the page, devices, schedule, library source).
 * `mode="page"`: a library lookbook (Admin → Lookbooks) — its own page, so no placement, devices or schedule.
 */
export function LookbookFields({ value, onChange, builtIns, stock, stats, statsSince, afterOptions, titles, onTitles, limits, disabled, mode = "homepage", library = [], films = [] }: { value: StoredLookbook; onChange: (v: StoredLookbook) => void; builtIns: string[]; stock: Record<string, StyleStock>; stats: LookStatsRow[]; statsSince: string | null; afterOptions: { id: string; label: string }[]; titles: Record<string, string>; onTitles: (t: Record<string, string>) => void; limits: LookbookLimits; disabled: boolean; mode?: "homepage" | "page"; library?: { slug: string; title: string; status: string }[]; films?: string[] }) {
  const home = mode === "homepage";
  const id = useId();
  const set = (patch: Partial<StoredLookbook>) => onChange({ ...value, ...patch });
  const setLook = (i: number, patch: Partial<StoredLookbook["looks"][number]>) => set({ looks: value.looks.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const nextImage = builtIns[value.looks.length % Math.max(1, builtIns.length)] ?? "";
  return (
    <fieldset disabled={disabled} className="space-y-5">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Check id={`${id}-on`} checked={value.enabled} onChange={(v) => set({ enabled: v })} label={home ? "Show the runway lookbook on the homepage" : "Show this lookbook (its page and the list)"} />
          {home && library.length ? (
            <Field id={`${id}-src`} label="Looks from" help="A library lookbook brings its own published looks, text and discount; the homepage keeps its on/off, place, devices and dates. Edit library lookbooks in Admin → Lookbooks.">
              <ASelect
                label="Looks from"
                className="w-full"
                value={value.source ?? "__here"}
                onValueChange={(v) => set({ source: v === "__here" ? undefined : v })}
                options={[{ value: "__here", label: "The looks saved here" }, ...library.map((l) => ({ value: l.slug, label: `Library: ${l.title}${l.status === "published" ? "" : ` (${l.status} — not shown until published)`}` }))]}
              />
            </Field>
          ) : null}
          <Field id={`${id}-t`} label="Title" help="Up to 40 characters, e.g. Autumn Winter 2026.">
            <AInput id={`${id}-t`} value={value.title} maxLength={40} onChange={(e) => set({ title: e.target.value })} />
          </Field>
          <Field id={`${id}-b`} label="Text under the title (optional)" help="Up to 200 characters.">
            <ATextarea id={`${id}-b`} rows={3} value={value.blurb} maxLength={200} onChange={(e) => set({ blurb: e.target.value })} />
          </Field>
        </div>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${id}-c`} label="Button text" help="Under the look number, e.g. Shop the look.">
              <AInput id={`${id}-c`} value={value.ctaLabel} maxLength={24} onChange={(e) => set({ ctaLabel: e.target.value })} />
            </Field>
            <Field id={`${id}-n`} label="First look number" help={`1–${limits.lookbookFirstNumber}: shown as “Look 21”, then 22…`}>
              <AInput id={`${id}-n`} type="number" inputMode="numeric" min={1} max={limits.lookbookFirstNumber} value={value.firstNumber} onChange={(e) => set({ firstNumber: Number(e.target.value) })} />
            </Field>
          </div>
          <Check id={`${id}-r`} checked={value.rail} onChange={(v) => set({ rail: v })} label="Show the product rail beside the stage (desktop only)" />
          <ASelect
            label="Rail card picture"
            className="w-full"
            value={value.railImage}
            onValueChange={(v) => set({ railImage: v === "look" ? "look" : "product" })}
            options={[
              { value: "product", label: "Product photo (a crop of the look if the product has no photo)" },
              { value: "look", label: "Always a crop of the look (top piece, bottom piece…)" },
            ]}
          />
        </div>
      </div>

      {home ? (
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id={`${id}-dv`} label="Show on">
          <ASelect
            label="Show on"
            className="w-full"
            value={value.devices ? value.devices[0] : "both"}
            onValueChange={(v) => set({ devices: v === "both" ? undefined : [v as "mobile" | "desktop"] })}
            options={[
              { value: "both", label: "Phones + desktop" },
              { value: "mobile", label: "Phones only" },
              { value: "desktop", label: "Desktop only" },
            ]}
          />
          {value.devices && value.bundle?.enabled ? (
            <p className="mt-1 text-xs text-muted-foreground">The &ldquo;whole look&rdquo; discount still applies in the bag on every device — a shopper may see the look on a phone and buy on a laptop.</p>
          ) : null}
        </Field>
        <Field id={`${id}-st`} label="Starts (optional)" help="Empty = now.">
          <AInput id={`${id}-st`} type="datetime-local" value={toLocalInput(value.startsAt)} onChange={(e) => set({ startsAt: fromLocalInput(e.target.value) })} />
        </Field>
        <Field id={`${id}-en`} label="Ends (optional)" help="Empty = keeps showing. Takes effect within a few minutes.">
          <AInput id={`${id}-en`} type="datetime-local" value={toLocalInput(value.endsAt)} onChange={(e) => set({ endsAt: fromLocalInput(e.target.value) })} />
        </Field>
      </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field id={`${id}-th`} label="Stage">
          <ASelect label="Stage" className="w-full" value={value.theme?.stage ?? "light"} onValueChange={(v) => set({ theme: { stage: v === "dark" ? "dark" : "light", font: value.theme?.font ?? "lexend", speed: value.theme?.speed ?? "normal" } })} options={[{ value: "light", label: "Light (white)" }, { value: "dark", label: "Dark (black)" }]} />
        </Field>
        <Field id={`${id}-fn`} label="Display font">
          <ASelect label="Display font" className="w-full" value={value.theme?.font ?? "lexend"} onValueChange={(v) => set({ theme: { stage: value.theme?.stage ?? "light", font: v === "anton" ? "anton" : "lexend", speed: value.theme?.speed ?? "normal" } })} options={[{ value: "lexend", label: "Lexend Zetta (wide)" }, { value: "anton", label: "Anton (store font)" }]} />
        </Field>
        <Field id={`${id}-sp`} label="Scroll per look">
          <ASelect label="Scroll per look" className="w-full" value={value.theme?.speed ?? "normal"} onValueChange={(v) => set({ theme: { stage: value.theme?.stage ?? "light", font: value.theme?.font ?? "lexend", speed: v === "slow" || v === "fast" ? v : "normal" } })} options={[{ value: "slow", label: "Slow (more scroll)" }, { value: "normal", label: "Normal" }, { value: "fast", label: "Fast (less scroll)" }]} />
        </Field>
        {home ? (
          <Field id={`${id}-af`} label="Place on the page">
            <ASelect label="Place on the page" className="w-full" value={value.after ?? "__builtin"} onValueChange={(v) => set({ after: v === "__builtin" ? undefined : v })} options={[{ value: "__builtin", label: "Built-in place" }, ...afterOptions.map((o) => ({ value: o.id, label: `After: ${o.label}` }))]} />
          </Field>
        ) : null}
      </div>
      <Field id={`${id}-cr`} label="Shoot credit (optional)" help="Up to 80 characters, e.g. Shot by Asha Rao · Mumbai. Shown small under the text.">
        <AInput id={`${id}-cr`} value={value.credit ?? ""} maxLength={80} onChange={(e) => set({ credit: e.target.value || undefined })} />
      </Field>
      <div className="space-y-1">
        <Check id={`${id}-ugc`} checked={value.ugc === true} onChange={(v) => set({ ugc: v || undefined })} label="Show customers' photos of each look's pieces (#WearTheHood)" />
        <p className="pl-6 text-xs text-muted-foreground">
          Only photos a customer chose to publish and you approved in Admin → #WearTheHood, tagged with a piece of the look. A camera button on the look opens them. Customers who don&apos;t want to share simply don&apos;t — nothing is asked here.
        </p>
      </div>

      <fieldset className="space-y-3 rounded-lg border border-border p-3">
        <legend className="px-1 text-sm font-medium">&ldquo;Buy the whole look&rdquo; discount</legend>
        <Check id={`${id}-bd`} checked={value.bundle?.enabled ?? false} onChange={(v) => set({ bundle: { enabled: v, defaultPercent: value.bundle?.defaultPercent ?? limits.lookBundleDefault } })} label="Give a discount when every piece of a look is in the bag" />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`${id}-bp`} label="Default discount (%)" help={`0–${limits.lookBundleMax}%, whole numbers (starts at ${limits.lookBundleDefault}%). Used for every look that has no % of its own. 0 = only looks with their own %.`}>
            <AInput
              id={`${id}-bp`}
              type="number"
              inputMode="numeric"
              min={0}
              max={limits.lookBundleMax}
              step={1}
              value={value.bundle?.defaultPercent ?? limits.lookBundleDefault}
              onChange={(e) => set({ bundle: { enabled: value.bundle?.enabled ?? false, defaultPercent: e.target.value === "" ? 0 : Number(e.target.value) } })}
            />
          </Field>
          <p className="self-end text-xs text-muted-foreground">
            One unit of each piece gets the % off, in the bag and at checkout (the server works it out). It also needs <b>Admin → Settings → Checkout → Lookbook &ldquo;buy the whole look&rdquo; discounts</b> switched on — switching that off stops every lookbook discount at once. A safety limit of {limits.lookBundleMax}% is fixed in the code.
          </p>
        </div>
      </fieldset>

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <ALabel>
            Looks · {value.looks.length} (2–{limits.lookbookLooks})
          </ALabel>
          <AButton size="sm" variant="outline" disabled={value.looks.length >= limits.lookbookLooks || !nextImage} onClick={() => set({ looks: [...value.looks, { image: nextImage, alt: `Look ${value.looks.length + 1}`, productIds: [], href: null, model: null }] })}>
            <AIcon icon={Add01Icon} /> Add look
          </AButton>
        </div>
        {value.looks.map((look, i) => (
          <div key={i} className="space-y-3 rounded-lg border border-border p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">Look {value.firstNumber + i}</span>
              <div className="flex">
                <IconButton icon={ArrowUp01Icon} label={`Move look ${i + 1} up`} disabled={i === 0} onClick={() => set({ looks: move(value.looks, i, -1) })} />
                <IconButton icon={ArrowDown01Icon} label={`Move look ${i + 1} down`} disabled={i === value.looks.length - 1} onClick={() => set({ looks: move(value.looks, i, 1) })} />
                <IconButton icon={Delete02Icon} label={`Remove look ${i + 1}`} tone="danger" disabled={value.looks.length <= 2} onClick={() => set({ looks: value.looks.filter((_, j) => j !== i) })} />
              </div>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3">
                <ImagePicker id={`${id}-i${i}`} label="Cut-out figure" kind="cutout" value={look.image} onChange={(v) => v && setLook(i, { image: v })} builtIns={builtIns} allowNone={false} aspect="h-24 w-12" help="PNG with a transparent background, head to toe, cropped tight: 1000–3000 px tall, taller than wide (e.g. 1000 × 2400). The server checks the background really is transparent; the store serves it as WebP / AVIF." />
                <Field id={`${id}-a${i}`} label="Look description (alt text)">
                  <AInput id={`${id}-a${i}`} value={look.alt} maxLength={140} onChange={(e) => setLook(i, { alt: e.target.value })} />
                </Field>
                <Field id={`${id}-nm${i}`} label="Look name (optional)" help="Up to 40 characters, e.g. Street Uniform. Shown under the look number.">
                  <AInput id={`${id}-nm${i}`} value={look.name ?? ""} maxLength={40} onChange={(e) => setLook(i, { name: e.target.value })} />
                </Field>
                <Field id={`${id}-sn${i}`} label="Styling note (optional)" help="Up to 160 characters, e.g. Oversized hoodie over wide cargos — size up for the drop.">
                  <ATextarea id={`${id}-sn${i}`} rows={2} value={look.story ?? ""} maxLength={160} onChange={(e) => setLook(i, { story: e.target.value })} />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field id={`${id}-mh${i}`} label="Model's height (optional)" help={`e.g. 6'0" or 183 cm`}>
                    <AInput id={`${id}-mh${i}`} value={look.model?.height ?? ""} maxLength={16} onChange={(e) => setLook(i, { model: { height: e.target.value, size: look.model?.size ?? "" } })} />
                  </Field>
                  <Field id={`${id}-ms${i}`} label="Size the model wears" help={`e.g. M or 32. Shown as “Model is 6'0" · wears M”.`}>
                    <AInput id={`${id}-ms${i}`} value={look.model?.size ?? ""} maxLength={10} onChange={(e) => setLook(i, { model: { height: look.model?.height ?? "", size: e.target.value } })} />
                  </Field>
                </div>
              </div>
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <ALabel>Pieces in the rail (up to {limits.lookbookPieces})</ALabel>
                  <ProductPicker ids={look.productIds} titles={titles} onTitles={onTitles} onChange={(productIds) => setLook(i, { productIds, crops: look.crops ? Object.fromEntries(Object.entries(look.crops).filter(([k]) => productIds.includes(k))) : undefined, hotspots: look.hotspots ? Object.fromEntries(Object.entries(look.hotspots).filter(([k]) => productIds.includes(k))) : undefined })} max={limits.lookbookPieces} />
                  {look.productIds.length ? (
                    <ul className="space-y-1" aria-label={`Stock of the pieces in look ${value.firstNumber + i}`}>
                      {look.productIds.map((pid) => {
                        const w = pieceWarning(pid, stock[pid]?.colours);
                        return (
                          <li key={pid} className="flex items-center justify-between gap-2 text-xs">
                            <span className="min-w-0 truncate">{titles[pid] ?? pid}</span>
                            <StatusBadge status={w.tone} tone={w.tone} label={w.label} />
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                  <p className="text-xs text-muted-foreground">Name, price, photo and stock come from the product. Sold-out pieces show &ldquo;Sold out · Notify me&rdquo; on the store. None picked = no rail cards for this look.</p>
                  {look.productIds.length ? (
                    <details className="rounded-md border border-border">
                      <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Card picture crop ({look.productIds.length})</summary>
                      <div className="space-y-2 p-2">
                        <p className="text-xs text-muted-foreground">
                          Which part of the look each card shows {value.railImage === "product" ? "when the product has no photo of its own" : ""}. Move the sliders until the piece fills the frame.
                        </p>
                        {look.productIds.map((pid, j, all) => {
                          const step = 1 / Math.max(1, all.length);
                          const auto = all.length > 1 ? { top: Math.max(0, j * step - 0.06), bottom: Math.min(1, (j + 1) * step + 0.12), x: 0.5 } : { top: 0, bottom: 1, x: 0.5 };
                          return (
                            <CropFields
                              key={pid}
                              id={`${id}-cr${i}-${j}`}
                              image={look.image}
                              label={titles[pid] ?? pid}
                              value={look.crops?.[pid]}
                              auto={auto}
                              onChange={(c) => {
                                const crops = { ...(look.crops ?? {}) };
                                if (c) crops[pid] = c;
                                else delete crops[pid];
                                setLook(i, { crops: Object.keys(crops).length ? crops : undefined });
                              }}
                            />
                          );
                        })}
                      </div>
                    </details>
                  ) : null}
                  {look.productIds.length ? (
                    <details className="rounded-md border border-border">
                      <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Dots on the figure ({Object.keys(look.hotspots ?? {}).length}/{look.productIds.length})</summary>
                      <div className="space-y-2 p-2">
                        <p className="text-xs text-muted-foreground">A dot on the garment opens that piece (size, Add to bag). Place it on the piece itself.</p>
                        {look.productIds.map((pid, j) => (
                          <HotspotFields
                            key={pid}
                            id={`${id}-hs${i}-${j}`}
                            image={look.image}
                            label={titles[pid] ?? pid}
                            value={look.hotspots?.[pid]}
                            onChange={(h) => {
                              const all = { ...(look.hotspots ?? {}) };
                              if (h) all[pid] = h;
                              else delete all[pid];
                              setLook(i, { hotspots: Object.keys(all).length ? all : undefined });
                            }}
                          />
                        ))}
                      </div>
                    </details>
                  ) : null}
                </div>
                {films.length ? (
                  <Field id={`${id}-fm${i}`} label="Video (optional)" help="A short film of this look, made by us and built with scripts/build-brand-film.py. Visitors open it with the play button; it loads only then.">
                    <ASelect label="Video" className="w-full" value={look.film ?? "__none"} onValueChange={(v) => setLook(i, { film: v === "__none" ? undefined : v })} options={[{ value: "__none", label: "No video" }, ...films.map((f) => ({ value: f, label: f }))]} />
                  </Field>
                ) : null}
                <Field id={`${id}-bl${i}`} label="This look's discount (%)" help={`Empty = the default (${value.bundle?.defaultPercent ?? limits.lookBundleDefault}%). 0 = no discount for this look. Up to ${limits.lookBundleMax}%. Needs 2+ pieces.`}>
                  <AInput
                    id={`${id}-bl${i}`}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={limits.lookBundleMax}
                    step={1}
                    placeholder={`Default (${value.bundle?.defaultPercent ?? limits.lookBundleDefault}%)`}
                    value={look.bundlePercent ?? ""}
                    onChange={(e) => setLook(i, { bundlePercent: e.target.value === "" ? null : Number(e.target.value) })}
                  />
                </Field>
                <Field id={`${id}-h${i}`} label="Button link (optional)" help="A page on this store, e.g. /collections/autumn. Empty = the first piece's page (no pieces = no button).">
                  <AInput id={`${id}-h${i}`} value={look.href ?? ""} maxLength={200} onChange={(e) => setLook(i, { href: e.target.value.trim() === "" ? null : e.target.value })} />
                </Field>
              </div>
            </div>
          </div>
        ))}
      </div>

      <LookbookPreview value={value} titles={titles} stock={stock} />
      <LookStats rows={stats} since={statsSince} looks={value.looks} firstNumber={value.firstNumber} />
    </fieldset>
  );
}

// ── Word tapes + film band fields ───────────────────────────────────────────────────────────────

const toWords = (t: string) => t.split("\n").map((w) => w.trim()).filter(Boolean);

function TapesFields({ value, onChange, drop, limits, disabled }: { value: StoredMarquee; onChange: (v: StoredMarquee) => void; drop: boolean; limits: View["limits"]; disabled: boolean }) {
  const id = useId();
  const set = (patch: Partial<StoredMarquee>) => onChange({ ...value, ...patch });
  // Text areas keep the admin's typing as is (empty rows too); the word lists are rebuilt from them.
  const [front, setFront] = useState(value.front.join("\n"));
  const [back, setBack] = useState(value.back.join("\n"));
  const help = `One word or short phrase per row, 1–${limits.tapeWords} rows, up to ${limits.tapeWordLength} characters. English letters, numbers, spaces and ' - & , . ! only (the display font has no other characters).`;
  return (
    <fieldset disabled={disabled} className="space-y-4">
      <Check id={`${id}-on`} checked={value.enabled} onChange={(v) => set({ enabled: v })} label="Show the word tapes on the homepage" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Field id={`${id}-f`} label="Yellow tape (front)" help={help}>
          <ATextarea
            id={`${id}-f`}
            rows={5}
            value={front}
            onChange={(e) => {
              setFront(e.target.value);
              set({ front: toWords(e.target.value) });
            }}
          />
        </Field>
        <Field id={`${id}-b`} label="Black tape (behind)" help={help}>
          <ATextarea
            id={`${id}-b`}
            rows={5}
            value={back}
            onChange={(e) => {
              setBack(e.target.value);
              set({ back: toWords(e.target.value) });
            }}
          />
        </Field>
      </div>
      <Check
        id={`${id}-l`}
        checked={value.liveLinks}
        onChange={(v) => set({ liveLinks: v })}
        label={drop ? "Add the drop's pieces as links and the “N left” count (from real stock) to the yellow tape" : "Add the store's categories as links to the yellow tape"}
      />
    </fieldset>
  );
}

function FilmFields({ value, onChange, films, disabled, where = "band" }: { value: StoredFilm; onChange: (v: StoredFilm) => void; films: string[]; disabled: boolean; where?: "band" | "intro" }) {
  const id = useId();
  const set = (patch: Partial<StoredFilm>) => onChange({ ...value, ...patch });
  return (
    <fieldset disabled={disabled} className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <Check id={`${id}-on`} checked={value.enabled} onChange={(v) => set({ enabled: v })} label={where === "intro" ? "Show the intro film at the top of the homepage" : "Show the film band on the homepage"} />
        <Field id={`${id}-fm`} label="Film" help="Films are prepared for the web by the developer (small and muted; a phone crop only when the film has no text in the frame). Video upload isn't available yet.">
          <ASelect label="Film" className="w-full" value={value.film} onValueChange={(film) => set({ film })} options={films.map((f) => ({ value: f, label: f.replaceAll("-", " ") }))} />
        </Field>
        <Field id={`${id}-lb`} label="Film description (for screen readers)" help="e.g. The Alpha Hood logo film (4–80 characters).">
          <AInput id={`${id}-lb`} value={value.label} maxLength={80} onChange={(e) => set({ label: e.target.value })} />
        </Field>
      </div>
      <div className="space-y-4">
        <Field id={`${id}-e`} label="Small line under the film" help="Optional, up to 80 characters.">
          <AInput id={`${id}-e`} value={value.eyebrow} maxLength={80} onChange={(e) => set({ eyebrow: e.target.value })} />
        </Field>
        <Check id={`${id}-c`} checked={value.cta !== null} onChange={(v) => set({ cta: v ? { label: "Our story", href: "/about" } : null })} label="Show a button under the film" />
        {value.cta ? <CtaFields id={id} value={value.cta} onChange={(cta) => set({ cta })} help="A page on this store, e.g. /about" /> : null}
      </div>
    </fieldset>
  );
}

// ── Exclusive drop: spotlight + points fields ───────────────────────────────────────────────────

function SpotlightFields({ index, count, value, titles, onTitles, stock, onStockChanged, maxDetails, editionMax, disabled, onChange, onMove, onRemove }: { index: number; count: number; value: StoredSpotlight; titles: Record<string, string>; onTitles: (t: Record<string, string>) => void; stock?: StyleStock; onStockChanged: () => void; maxDetails: number; editionMax: number; disabled: boolean; onChange: (v: StoredSpotlight) => void; onMove: (d: -1 | 1) => void; onRemove: () => void }) {
  const id = useId();
  const set = (patch: Partial<StoredSpotlight>) => onChange({ ...value, ...patch });
  const [details, setDetails] = useState(value.details.join("\n"));
  return (
    <fieldset disabled={disabled} className="rounded-lg border border-border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <legend className="text-sm font-semibold">Spotlight {index + 1}{value.title ? ` — ${value.title}` : ""}</legend>
        <div className="flex items-center">
          <IconButton icon={ArrowUp01Icon} label="Move spotlight up" disabled={index === 0} onClick={() => onMove(-1)} />
          <IconButton icon={ArrowDown01Icon} label="Move spotlight down" disabled={index === count - 1} onClick={() => onMove(1)} />
          <Confirm trigger={<IconButton icon={Delete02Icon} tone="danger" label="Remove spotlight" disabled={count <= 1} />} title="Remove this spotlight?" description="Nothing changes on the store until you save." confirmLabel="Remove" destructive onConfirm={onRemove} />
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${id}-l`} label="Small line" help="e.g. Piece 01">
              <AInput id={`${id}-l`} value={value.lead} maxLength={30} onChange={(e) => set({ lead: e.target.value })} />
            </Field>
            <Field id={`${id}-t`} label="Big title" help="e.g. The Hoodie (up to 40)">
              <AInput id={`${id}-t`} value={value.title} maxLength={40} onChange={(e) => set({ title: e.target.value })} />
            </Field>
          </div>
          <Field id={`${id}-d`} label="Details" help={`One per row, up to ${maxDetails} (fabric, fit, signature, certificate…).`}>
            <ATextarea
              id={`${id}-d`}
              rows={4}
              value={details}
              onChange={(e) => {
                setDetails(e.target.value);
                set({ details: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) });
              }}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${id}-s`} label="Hand-signed by (optional)">
              <AInput id={`${id}-s`} value={value.signedBy ?? ""} maxLength={40} onChange={(e) => set({ signedBy: e.target.value || null })} />
            </Field>
            <Field id={`${id}-e`} label="Pieces in the edition (optional)" help={`1–${editionMax.toLocaleString("en-IN")}`}>
              <AInput id={`${id}-e`} type="number" inputMode="numeric" min={1} max={editionMax} value={value.editionSize ?? ""} onChange={(e) => set({ editionSize: e.target.value === "" ? null : Number(e.target.value) })} />
            </Field>
          </div>
          <Check id={`${id}-r`} checked={value.reverse} onChange={(v) => set({ reverse: v })} label="Photos on the right (desktop)" />
        </div>
        <div className="space-y-1.5">
          <ALabel>Product</ALabel>
          <ProductPicker ids={value.productId ? [value.productId] : []} titles={titles} onTitles={onTitles} onChange={(ids) => set({ productId: ids[0] ?? "" })} max={1} />
          <p className="text-xs text-muted-foreground">Price, photos, colours, sizes and stock come from the product. Its price shows without any MRP or discount.</p>
          {value.productId ? <SpotlightStock stock={stock} onChanged={onStockChanged} /> : null}
        </div>
      </div>
    </fieldset>
  );
}

function PointsFields({ value, onChange, max, disabled }: { value: StoredPoints; onChange: (v: StoredPoints) => void; max: number; disabled: boolean }) {
  const id = useId();
  const set = (patch: Partial<StoredPoints>) => onChange({ ...value, ...patch });
  return (
    <fieldset disabled={disabled} className="space-y-4">
      <Field id={`${id}-t`} label="Title">
        <AInput id={`${id}-t`} value={value.title} maxLength={50} onChange={(e) => set({ title: e.target.value })} />
      </Field>
      <div className="grid gap-3 lg:grid-cols-2">
        {value.points.map((pt, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Field id={`${id}-p${i}`} label={`Point ${i + 1} title`}>
                  <AInput id={`${id}-p${i}`} value={pt.title} maxLength={30} onChange={(e) => set({ points: value.points.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} />
                </Field>
              </div>
              <IconButton icon={Delete02Icon} tone="danger" label={`Remove point ${i + 1}`} disabled={value.points.length <= 1} onClick={() => set({ points: value.points.filter((_, j) => j !== i) })} />
            </div>
            <ATextarea aria-label={`Point ${i + 1} text`} rows={2} maxLength={160} value={pt.text} onChange={(e) => set({ points: value.points.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
          </div>
        ))}
      </div>
      {value.points.length < max ? (
        <AButton size="sm" variant="outline" onClick={() => set({ points: [...value.points, { title: "", text: "" }] })}>
          <AIcon icon={Add01Icon} /> Add point
        </AButton>
      ) : null}
    </fieldset>
  );
}

/** Live stock of every colour × size of the spotlight's style, with links to edit the product and change stock. */
function SpotlightStock({ stock, onChanged }: { stock?: StyleStock; onChanged: () => void }) {
  const { can } = useAdmin();
  if (!stock) return <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">Save the page to see this product&apos;s stock here.</p>;
  const sizes = [...new Set(stock.colours.flatMap((c) => c.sizes.map((x) => x.label)))];
  const total = stock.colours.reduce((n, c) => n + (c.status === "active" ? c.sizes.reduce((m, x) => m + x.stock, 0) : 0), 0);
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">
          Stock · <span className={total === 0 ? "text-red-600" : undefined}>{total} {stock.colours.some((c) => c.status === "active" && c.soldOutHold) ? "in stock" : "on sale"}</span>
          {stock.colours.some((c) => c.status === "active" && c.soldOutHold) ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">Shown as sold out</span> : null}
        </p>
        <div className="flex gap-2">
          <AButton size="sm" variant="outline" asChild>
            <a href={`/admin/catalog/style/${stock.styleId}`} target="_blank" rel="noopener">
              Edit product ↗
            </a>
          </AButton>
          <AButton size="sm" variant="outline" asChild>
            <a href={`/admin/inventory?q=${encodeURIComponent((stock.colours[0]?.sku ?? "").replace(/-[^-]+$/, ""))}`} target="_blank" rel="noopener">
              Manage stock ↗
            </a>
          </AButton>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-1 pr-3 font-medium">Colour</th>
              {sizes.map((sz) => (
                <th key={sz} className="px-2 py-1 text-right font-medium">
                  {sz}
                </th>
              ))}
              <th className="py-1 pl-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {stock.colours.map((c) => {
              const row = c.sizes.reduce((n, x) => n + x.stock, 0);
              return (
                <tr key={c.id} className="border-t border-border">
                  <td className="py-1 pr-3">
                    {c.colour}
                    {c.status !== "active" ? <span className="ml-1 text-muted-foreground">({c.status})</span> : null}
                  </td>
                  {sizes.map((sz) => {
                    const n = c.sizes.find((x) => x.label === sz)?.stock;
                    return (
                      <td key={sz} className={cn("px-2 py-1 text-right tabular-nums", n === 0 && "text-red-600", n !== undefined && n > 0 && n <= 3 && "text-orange-600")}>
                        {n ?? "—"}
                      </td>
                    );
                  })}
                  <td className={cn("py-1 pl-2 text-right font-medium tabular-nums", row === 0 && "text-red-600")}>{row}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">Red = sold out, orange = 3 or fewer. Customers see &ldquo;N left&rdquo; and &ldquo;Sold out&rdquo; from these numbers.</p>
      <SoldOutHold styleId={stock.styleId} colours={stock.colours} canEdit={can("catalog.write")} onChanged={onChanged} />
    </div>
  );
}
