import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HINDI_KEYS } from "./i18n";

/** POS-NFR-05: every register label passed to t("…") has a Hindi translation (no silent English leftovers). */
describe("register Hindi labels", () => {
  it("every t(\"…\") key in components/pos has a translation", () => {
    const dir = join(process.cwd(), "components", "pos");
    const used = new Set<string>();
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".tsx"))) {
      for (const m of readFileSync(join(dir, f), "utf8").matchAll(/[^A-Za-z]t\("([^"]+)"\)/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(20);
    expect([...used].filter((k) => !HINDI_KEYS.includes(k))).toEqual([]);
  });
});
