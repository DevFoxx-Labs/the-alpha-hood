import type { CatalogStore } from "@/lib/catalog/store";
import type { CommerceAdapter } from "@/lib/commerce/types";
import { readSiteUrl } from "@/lib/seo/site";
import { normaliseSize, type ProductCode } from "./format";

/**
 * CODE-10: the ONE way to turn a scan / typed code into a sellable unit — admin search, "Where is it?", pack check,
 * receiving, returns QC, transfers, stock take, POS lookup and `/q` all call this. The client never maps codes.
 *
 * 1. Normalise: strip control characters and scanner prefixes/suffixes, trim, upper-case; refuse > 64 characters or
 *    characters outside A-Z 0-9 - / : . (a `/q/<code>` link from OUR QR is read for its path; any other URL is
 *    refused and never fetched — no SSRF).
 * 2. Exact lookup in the code index (`product_codes`).
 * 3. unit (size SKU / GTIN) · colour (colour SKU: the caller asks for a size) · retired (resolves, not sellable)
 *    · unknown.
 */
export type Resolved =
  | { kind: "unit"; code: string; productId: string; size: string; via: "size_sku" | "gtin" }
  | { kind: "colour"; code: string; productId: string }
  | { kind: "retired"; code: string; productId: string; size: string | null }
  | { kind: "unknown"; code: string | null };

export const CODE_MAX = 64;
const ALLOWED = /^[A-Z0-9\-/:.]+$/;

/** The site's own host for `/q/` links (the one site-URL reader, lib/seo/site.ts). */
function ownHosts(env: Record<string, string | undefined>): string[] {
  try {
    return [new URL(readSiteUrl(env)).host.toLowerCase()];
  } catch {
    return [];
  }
}

/** Returns the clean code, or null when the input can't be a code we issued. Pure. */
export function normaliseCode(raw: unknown, env: Record<string, string | undefined> = process.env): string | null {
  if (typeof raw !== "string") return null;
  // Scanners add CR/LF/TAB and sometimes symbology prefixes like "]C0" (Code 128) or "]E0" (EAN).
  let s = raw.replace(/[\u0000-\u001f\u007f-\u009f​-‏﻿]/g, "").trim();
  if (s.length === 0 || s.length > 256) return null;
  s = s.replace(/^\][A-Za-z]\d/, "");
  // Our own QR: https://<our host>/q/<code>. Anything else that looks like a URL is refused (never fetched).
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    const hosts = ownHosts(env);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!hosts.includes(u.host.toLowerCase()) || !u.pathname.startsWith("/q/")) return null;
    s = decodeURIComponent(u.pathname.slice(3)).split("/")[0] ?? "";
  } else if (s.startsWith("/q/")) {
    s = s.slice(3).split("/")[0] ?? "";
  }
  s = s.trim().toUpperCase();
  if (s.length === 0 || s.length > CODE_MAX || !ALLOWED.test(s)) return null;
  return s;
}

export interface CodeIndex {
  findCode(code: string): Promise<ProductCode | null>;
}

export async function resolveCode(index: CodeIndex, raw: unknown, env: Record<string, string | undefined> = process.env): Promise<Resolved> {
  const code = normaliseCode(raw, env);
  if (!code) return { kind: "unknown", code: null };
  const c = await index.findCode(code);
  if (!c) return { kind: "unknown", code };
  if (c.status === "retired") return { kind: "retired", code, productId: c.productId, size: c.size };
  if (c.kind === "colour_sku" || c.size === null) return { kind: "colour", code, productId: c.productId };
  return { kind: "unit", code, productId: c.productId, size: c.size, via: c.kind === "gtin" ? "gtin" : "size_sku" };
}

/**
 * The code index for the configured store: the own-backend catalogue (`product_codes`), or — on the mock / platform
 * catalogue in development — an index derived from the catalogue's products (size SKU = `{sku}-{SIZE}`).
 */
export function codeIndexFor(catalog: Pick<CatalogStore, "findCode"> | null, commerce: CommerceAdapter): CodeIndex {
  if (catalog) return catalog;
  let built: Promise<Map<string, ProductCode>> | null = null;
  const build = async () => {
    const m = new Map<string, ProductCode>();
    for (let offset = 0; offset < 10_000; offset += 60) {
      const { products, total } = await commerce.listProducts({ limit: 60, offset });
      for (const p of products) {
        m.set(p.sku.toUpperCase(), { code: p.sku.toUpperCase(), kind: "colour_sku", productId: p.id, size: null, status: "active" });
        for (const s of p.sizes) {
          const sku = `${p.sku}-${normaliseSize(s.label)}`.toUpperCase();
          m.set(sku, { code: sku, kind: "size_sku", productId: p.id, size: s.label, status: "active" });
        }
      }
      if (products.length === 0 || offset + 60 >= total) break;
    }
    return m;
  };
  return {
    async findCode(code) {
      built ??= build();
      return (await built).get(code) ?? null;
    },
  };
}
