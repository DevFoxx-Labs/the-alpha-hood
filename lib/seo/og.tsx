import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

/**
 * Per-product Open Graph cards (CMS-03), drawn with next/og — no external image service. The site-wide share
 * image, favicon and app icons are the brand-kit files (app/opengraph-image.png, app/icon.svg, …). The kit's
 * horizontal lockup (on-dark) is read from /assets (Next docs: local assets relative to the project root).
 * The bundled font has no ₹ glyph, so prices are written "Rs".
 */
export const OG_SIZE = { width: 1200, height: 630 };

let lockup: Promise<string> | null = null;
function lockupSrc(): Promise<string> {
  lockup ??= readFile(join(process.cwd(), "assets/brand/primary-horizontal_color-on-dark_tm@600.png"), "base64").then((b) => `data:image/png;base64,${b}`);
  return lockup;
}

export async function ogCard({ eyebrow, title, footer }: { eyebrow: string; title: string; footer?: string }) {
  const logo = await lockupSrc();
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#0A0A0A", color: "#ffffff", padding: 72 }}>
        <div style={{ display: "flex", fontSize: 28, letterSpacing: 6, color: "#F5C80B", fontWeight: 700 }}>{eyebrow.toUpperCase()}</div>
        <div style={{ display: "flex", fontSize: title.length > 40 ? 64 : 84, fontWeight: 800, lineHeight: 1.05, textTransform: "uppercase" }}>{title}</div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", fontSize: 34 }}>
          <span style={{ color: "#E4002B", fontWeight: 800 }}>{footer ?? ""}</span>
          {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
          <img src={logo} width={300} height={96} />
        </div>
      </div>
    ),
    OG_SIZE,
  );
}

/**
 * LB-D1: the image of a runway look as a data URL — read from our own media store (`/api/media/med_…`, our PNG
 * cut-outs) or, for the built-in looks, their PNG copies in assets/lookbook-og (server-only; next/og can't draw WebP).
 * Never fetched over the network; anything else = null (the card has no figure).
 */
async function lookImageSrc(src: string): Promise<string | null> {
  const media = /^\/api\/media\/(med_[a-f0-9]{32})$/.exec(src);
  if (media) {
    const { resolveMedia } = await import("@/lib/catalog/media");
    const item = await resolveMedia()?.get(media[1]).catch(() => null);
    return item && item.type === "image/png" && item.bytes.length ? `data:image/png;base64,${Buffer.from(item.bytes).toString("base64")}` : null;
  }
  const builtin = /^\/demo\/lookbook\/look-([1-6])\.webp$/.exec(src);
  if (builtin) {
    const png = await readFile(join(process.cwd(), "assets/lookbook-og", `look-${builtin[1]}.png`), "base64").catch(() => null);
    return png ? `data:image/png;base64,${png}` : null;
  }
  return null;
}

export async function ogLookCard({ eyebrow, title, subtitle, image }: { eyebrow: string; title: string; subtitle?: string; image: string }) {
  const [logo, figure] = await Promise.all([lockupSrc(), lookImageSrc(image)]);
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#F4F4F2", color: "#0A0A0A" }}>
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, width: 720 }}>
          <div style={{ display: "flex", fontSize: 26, letterSpacing: 6, fontWeight: 700 }}>{eyebrow.toUpperCase()}</div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontSize: 110, fontWeight: 800, lineHeight: 1, textTransform: "uppercase" }}>{title}</div>
            {subtitle ? <div style={{ display: "flex", marginTop: 16, fontSize: 40, fontWeight: 700, textTransform: "uppercase" }}>{subtitle}</div> : null}
          </div>
          <div style={{ display: "flex", background: "#0A0A0A", padding: "14px 20px", width: 340 }}>
            {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
            <img src={logo} width={300} height={96} />
          </div>
        </div>
        <div style={{ display: "flex", flex: 1, alignItems: "flex-end", justifyContent: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
          {figure ? <img src={figure} height={590} style={{ objectFit: "contain" }} /> : null}
        </div>
      </div>
    ),
    OG_SIZE,
  );
}

export function ogPrice(paise: number): string {
  return `Rs ${new Intl.NumberFormat("en-IN").format(Math.round(paise / 100))}`;
}
