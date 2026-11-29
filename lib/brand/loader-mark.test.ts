import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import mark from "./loader-mark.json";

const root = join(__dirname, "../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const eyeTag = `<path fill="#F5C80B" d="${mark.eyes}"/>`;

/** Brand rule: the loader never redraws or recolours the logo — every layer is cut from a master unchanged. */
describe("brand loader mark (scripts/build-loader-mark.mjs)", () => {
  for (const [name, masterPath, file] of [
    ["light", mark.master, mark.body],
    ["dark", mark.masterDark, mark.bodyDark],
  ] as const) {
    describe(name, () => {
      const master = read(masterPath);
      const body = read(join("public", file.src));

      it("eyes are the master's Wolf-eye Yellow path, byte for byte (shared by both masters)", () => {
        expect(master).toContain(eyeTag);
        expect(master).toContain(`viewBox="${mark.viewBox}"`);
        expect(master).toContain(`<g transform="${mark.transform}">`);
      });

      it("body is the master minus only the eye path", () => {
        expect(body).toBe(master.replace(eyeTag, ""));
      });

      it("file name carries its content hash (cached immutable) and the recorded size", () => {
        const hash = createHash("sha256").update(body).digest("hex").slice(0, 10);
        expect(file.src).toMatch(new RegExp(`^/brand/loader/wolf-body(-dark)?\\.${hash}\\.svg$`));
        expect(file.bytes).toBe(Buffer.byteLength(body));
      });
    });
  }
});
