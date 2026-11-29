#!/usr/bin/env node
/**
 * Brand loader (components/store/alpha-loader.tsx): splits the owner's logo masters into the layers the loader
 * animates, WITHOUT redrawing or recolouring anything:
 *   - the wolf without its eyes, for light and dark → public/brand/loader/wolf-body[-dark].<hash>.svg (cached immutable)
 *   - the two wolf-eye paths (identical in both masters) → lib/brand/loader-mark.json (inlined, so only the eyes animate)
 * Everything comes byte-for-byte from public/brand/logo/mark_color.svg and mark_color-on-dark.svg;
 * lib/brand/loader-mark.test.ts checks that.
 *
 * Run after a logo master changes:  node scripts/build-loader-mark.mjs
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(root, "public/brand/loader");
const OUT_JSON = join(root, "lib/brand/loader-mark.json");
const EYE_FILL = "#F5C80B"; // Wolf-eye Yellow (docs/brand/logo-kit/README.txt)

function split(master, stem) {
  const svg = readFileSync(join(root, master), "utf8");
  const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1];
  const transform = svg.match(/<g transform="([^"]+)">/)?.[1];
  const eyeTag = svg.match(new RegExp(`<path fill="${EYE_FILL}" d="([^"]+)"/>`));
  if (!viewBox || !transform || !eyeTag) throw new Error(`${master}: viewBox, <g transform> or the eye path not found`);
  if (svg.split(`fill="${EYE_FILL}"`).length !== 2) throw new Error(`${master}: expected exactly one eye path`);
  const body = svg.replace(eyeTag[0], "");
  const file = `${stem}.${createHash("sha256").update(body).digest("hex").slice(0, 10)}.svg`;
  for (const old of readdirSync(OUT_DIR)) if (new RegExp(`^${stem}\\.[0-9a-f]+\\.svg$`).test(old) && old !== file) rmSync(join(OUT_DIR, old));
  writeFileSync(join(OUT_DIR, file), body);
  return { master, viewBox, transform, eyes: eyeTag[1], body: { src: `/brand/loader/${file}`, bytes: Buffer.byteLength(body) } };
}

mkdirSync(OUT_DIR, { recursive: true });
const light = split("public/brand/logo/mark_color.svg", "wolf-body");
const dark = split("public/brand/logo/mark_color-on-dark.svg", "wolf-body-dark");
for (const k of ["viewBox", "transform", "eyes"]) if (light[k] !== dark[k]) throw new Error(`masters differ in ${k}: the eye layer must be shared`);

const mark = {
  master: light.master,
  masterDark: dark.master,
  viewBox: light.viewBox,
  transform: light.transform,
  eyes: light.eyes,
  body: light.body,
  bodyDark: dark.body,
};
writeFileSync(OUT_JSON, JSON.stringify(mark, null, 2) + "\n");
console.log(`wrote ${light.body.src} (${light.body.bytes} B), ${dark.body.src} (${dark.body.bytes} B), lib/brand/loader-mark.json`);
