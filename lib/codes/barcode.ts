/**
 * CODE-20 / CODE-21: barcode encoders, in-house (no package). Pure — used by the label print page (client) and tests.
 * Output is a list of bars in MODULES (the narrowest bar = 1 module); the renderer scales a module to a whole number
 * of printer dots so thermal printers at 203 dpi print crisp bars.
 *
 * - Code 128, code set B (every character of our SKUs: A–Z 0–9 - . / :), modulo-103 checksum, stop pattern.
 *   Quiet zones (10 modules each side) are added by the renderer.
 * - EAN-13 for a GTIN (only when one is registered): parity table, guards, check digit verified.
 */

/** Bar/space widths for Code 128 values 0–106 (106 = stop, 7 elements). Each symbol spans 11 modules (stop: 13). */
export const CODE128_PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
] as const;
const START_B = 104;
const STOP = 106;
export const CODE128_MAX = 48;

export class BarcodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BarcodeError";
  }
}

/** A run of dark or light modules, left to right. */
export interface Bar {
  dark: boolean;
  modules: number;
}

/** Code 128 symbol values (start B, data, checksum, stop). */
export function code128Values(text: string): number[] {
  if (text.length === 0 || text.length > CODE128_MAX) throw new BarcodeError(`Code 128: 1–${CODE128_MAX} characters`);
  const data = [...text].map((ch) => {
    const v = ch.charCodeAt(0) - 32;
    if (v < 0 || v > 95) throw new BarcodeError(`Code 128 set B can't encode ${JSON.stringify(ch)}`);
    return v;
  });
  const check = data.reduce((sum, v, i) => sum + v * (i + 1), START_B) % 103;
  return [START_B, ...data, check, STOP];
}

/** Code 128 bars (no quiet zone). Always starts and ends with a dark bar. */
export function code128(text: string): Bar[] {
  const bars: Bar[] = [];
  for (const v of code128Values(text)) {
    [...CODE128_PATTERNS[v]].forEach((w, i) => bars.push({ dark: i % 2 === 0, modules: Number(w) }));
  }
  return bars;
}

// ── EAN-13 ────────────────────────────────────────────────────────────────────────────────────────

const EAN_L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const EAN_G = EAN_L.map((l) => [...l].map((b) => (b === "1" ? "0" : "1")).reverse().join(""));
const EAN_R = EAN_L.map((l) => [...l].map((b) => (b === "1" ? "0" : "1")).join(""));
const EAN_PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

export function ean13CheckDigit(first12: string): number {
  const sum = [...first12].reduce((n, d, i) => n + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10;
}

/** EAN-13 as 95 module bits ("1" = dark), guards included. Refuses a wrong check digit. */
export function ean13Bits(code: string): string {
  if (!/^\d{13}$/.test(code)) throw new BarcodeError("EAN-13: 13 digits");
  if (ean13CheckDigit(code.slice(0, 12)) !== Number(code[12])) throw new BarcodeError("EAN-13: wrong check digit");
  const parity = EAN_PARITY[Number(code[0])];
  let bits = "101";
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === "L" ? EAN_L : EAN_G)[Number(code[i])];
  bits += "01010";
  for (let i = 7; i <= 12; i++) bits += EAN_R[Number(code[i])];
  return `${bits}101`;
}

export function ean13(code: string): Bar[] {
  const bars: Bar[] = [];
  for (const b of ean13Bits(code)) {
    const dark = b === "1";
    const last = bars.at(-1);
    if (last && last.dark === dark) last.modules++;
    else bars.push({ dark, modules: 1 });
  }
  return bars;
}

/** Total width in modules. */
export const barWidth = (bars: Bar[]) => bars.reduce((n, b) => n + b.modules, 0);
