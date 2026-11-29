#!/usr/bin/env node
/**
 * Brand loader (components/store/alpha-loader.tsx): splits the owner's logo master into the two layers the loader
 * animates, WITHOUT redrawing or recolouring anything:
 *   - the wolf without its eyes  → public/brand/loader/wolf-body.<hash>.svg (cached immutable, next.config.ts)
 *   - the two wolf-eye paths     → lib/brand/loader-mark.json (inlined, so only the eyes animate)
 * Both come byte-for-byte from public/brand/logo/mark_color.svg; lib/brand/loader-mark.test.ts checks that.
 *
 * Run after the logo master changes:  node scripts/build-loader-mark.mjs
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MASTER = join(root, "public/brand/logo/mark_color.svg");
const OUT_DIR = join(root, "public/brand/loader");
const OUT_JSON = join(root, "lib/brand/loader-mark.json");
const EYE_FILL = "#F5C80B"; // Wolf-eye Yellow (docs/brand/logo-kit/README.txt)

const svg = readFileSync(MASTER, "utf8");
const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1];
const transform = svg.match(/<g transform="([^"]+)">/)?.[1];
const eyeTag = svg.match(new RegExp(`<path fill="${EYE_FILL}" d="([^"]+)"/>`));
if (!viewBox || !transform || !eyeTag) throw new Error("mark_color.svg: viewBox, <g transform> or the eye path not found");
if (svg.split(`fill="${EYE_FILL}"`).length !== 2) throw new Error("mark_color.svg: expected exactly one eye path");

const body = svg.replace(eyeTag[0], "");
const hash = createHash("sha256").update(body).digest("hex").slice(0, 10);
const file = `wolf-body.${hash}.svg`;

mkdirSync(OUT_DIR, { recursive: true });
for (const old of readdirSync(OUT_DIR)) if (/^wolf-body\.[0-9a-f]+\.svg$/.test(old) && old !== file) rmSync(join(OUT_DIR, old));
writeFileSync(join(OUT_DIR, file), body);

const mark = { master: "public/brand/logo/mark_color.svg", body: { src: `/brand/loader/${file}`, bytes: Buffer.byteLength(body) }, viewBox, transform, eyes: eyeTag[1] };
writeFileSync(OUT_JSON, JSON.stringify(mark, null, 2) + "\n");
console.log(`wrote ${file} (${mark.body.bytes} B) and lib/brand/loader-mark.json (eyes ${eyeTag[1].length} chars)`);
