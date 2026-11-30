/**
 * GST document numbers (POS.md BILL-02, CGST Rule 46(b)): a consecutive serial, unique per financial year and
 * GSTIN, **at most 16 characters**. One format for every series — online invoices, credit notes, and later each
 * store's POS bills — so the 16-character rule lives in one place.
 *
 *   {PREFIX}/{FY}/{SEQ}   e.g.  INV/2627/000001  (15)   CN/2627/000042 (14)   MUM1/2627/000123 (16)
 *
 * - PREFIX: 2–4 characters, a letter then letters/digits. Each series has its own counter
 *   (`doc:{PREFIX}:{FY}`), allocated with the database's atomic counter — gap-free and never reused.
 * - FY: the Indian financial year as 4 digits ("2026-27" → "2627").
 * - SEQ: 6 digits (999,999 documents per series per year).
 *
 * CA to confirm before the first real invoice (known gaps). Not legal advice.
 */
export const DOCUMENT_NUMBER_MAX = 16;
export const SERIES_PREFIX_RE = /^[A-Z][A-Z0-9]{1,3}$/;
const FY_RE = /^(\d{4})-(\d{2})$/;
const SEQ_MAX = 999_999;

/** Online tax invoices (issued at dispatch, CHK-10). */
export const ONLINE_INVOICE_SERIES = "INV";
/** GST credit notes for returns (POS-RET-04 / online returns). */
export const CREDIT_NOTE_SERIES = "CN";

export class DocumentSeriesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentSeriesError";
  }
}

/** "2026-27" → "2627". */
export function fyCode(financialYear: string): string {
  const m = FY_RE.exec(financialYear);
  if (!m) throw new DocumentSeriesError(`Invalid financial year: ${financialYear}`);
  return `${m[1].slice(2)}${m[2]}`;
}

export function assertSeriesPrefix(prefix: string): string {
  if (!SERIES_PREFIX_RE.test(prefix)) throw new DocumentSeriesError(`Invalid series prefix: ${prefix}`);
  return prefix;
}

/** Counter name for a series in a financial year. */
export const seriesCounter = (prefix: string, financialYear: string) => `doc:${assertSeriesPrefix(prefix)}:${fyCode(financialYear)}`;

export function formatDocumentNumber(prefix: string, financialYear: string, seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 1 || seq > SEQ_MAX) throw new DocumentSeriesError(`Series ${prefix} ${financialYear} is full`);
  const n = `${assertSeriesPrefix(prefix)}/${fyCode(financialYear)}/${String(seq).padStart(6, "0")}`;
  if (n.length > DOCUMENT_NUMBER_MAX) throw new DocumentSeriesError(`Document number too long: ${n}`);
  return n;
}
