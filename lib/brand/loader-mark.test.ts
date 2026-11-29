import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import mark from "./loader-mark.json";

const root = join(__dirname, "../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

/** Brand rule: the loader never redraws or recolours the logo — both layers are cut from the master unchanged. */
describe("brand loader mark (scripts/build-loader-mark.mjs)", () => {
  const master = read(mark.master);
  const body = read(join("public", mark.body.src));

  it("eyes are the master's Wolf-eye Yellow path, byte for byte", () => {
    expect(master).toContain(`<path fill="#F5C80B" d="${mark.eyes}"/>`);
  });

  it("body is the master minus only the eye path (same viewBox, transform, colours)", () => {
    expect(body).toBe(master.replace(`<path fill="#F5C80B" d="${mark.eyes}"/>`, ""));
    expect(master).toContain(`viewBox="${mark.viewBox}"`);
    expect(master).toContain(`<g transform="${mark.transform}">`);
  });

  it("body file name carries its content hash (cached immutable) and the recorded size", () => {
    const hash = createHash("sha256").update(body).digest("hex").slice(0, 10);
    expect(mark.body.src).toBe(`/brand/loader/wolf-body.${hash}.svg`);
    expect(mark.body.bytes).toBe(Buffer.byteLength(body));
  });
});
