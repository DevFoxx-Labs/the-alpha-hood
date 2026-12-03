import { formatINR } from "@/lib/format";
import { amountInWords, TENDER_LABEL } from "@/lib/pos/sale-types";
import type { PosReturn } from "@/lib/pos/return-types";

/**
 * POS-RET-04: the GST credit note of a counter return, from the return's own snapshot. References the original bill.
 * 80 mm, black on white. Layout per POS.md §9 — the CA must confirm it before the first real credit note.
 */
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

export function CreditNote({ ret, seller }: { ret: PosReturn; seller: { legalName: string; storeName: string; address: string; gstin: string } }) {
  const t = ret.totals;
  return (
    <article className="mx-auto w-full max-w-[80mm] bg-white p-3 font-mono text-[11px] leading-snug text-black" aria-label={`Credit note ${ret.number}`}>
      <header className="text-center">
        <p className="text-[13px] font-bold">{seller.legalName}</p>
        <p>{seller.storeName}</p>
        <p>{seller.address}</p>
        <p className="font-bold">GSTIN {seller.gstin}</p>
        <p className="mt-1 border-y border-dashed border-black py-0.5 font-bold">CREDIT NOTE</p>
      </header>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2">
        <dt>Credit note no.</dt>
        <dd className="text-right font-bold">{ret.number}</dd>
        <dt>Date</dt>
        <dd className="text-right">{when(ret.createdAt)}</dd>
        <dt>Against bill</dt>
        <dd className="text-right">{ret.saleNumber}</dd>
        <dt>Bill date</dt>
        <dd className="text-right">{when(ret.saleDate)}</dd>
        <dt>By</dt>
        <dd className="text-right">{ret.staffName}</dd>
      </dl>
      <table className="mt-1 w-full border-t border-dashed border-black">
        <tbody>
          {ret.lines.map((l, i) => (
            <tr key={i} className="align-top">
              <td className="py-0.5 pr-1">
                <span className="block break-words">{l.title}</span>
                <span className="block">
                  {l.size} · HSN {l.hsn} · {l.condition === "damaged" ? "damaged" : "back in stock"}
                </span>
                <span className="block">
                  Taxable {formatINR(l.taxable)} · GST {l.gstRate}% (CGST {formatINR(l.cgst)} + SGST {formatINR(l.sgst)})
                </span>
              </td>
              <td className="py-0.5 text-right">{l.qty}</td>
              <td className="py-0.5 text-right">{formatINR(l.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-2 border-t border-dashed border-black pt-1">
        <dt>Taxable value</dt>
        <dd className="text-right">{formatINR(t.taxable)}</dd>
        <dt>CGST</dt>
        <dd className="text-right">{formatINR(t.cgst)}</dd>
        <dt>SGST</dt>
        <dd className="text-right">{formatINR(t.sgst)}</dd>
        {t.roundOff ? (
          <>
            <dt>Rounded off</dt>
            <dd className="text-right">{formatINR(t.roundOff)}</dd>
          </>
        ) : null}
        <dt className="text-[13px] font-bold">REFUND</dt>
        <dd className="text-right text-[13px] font-bold">{formatINR(t.refunded)}</dd>
      </dl>
      <p className="mt-0.5">{amountInWords(t.refunded)}</p>
      <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-2 border-t border-dashed border-black pt-1">
        {ret.refunds.map((p, i) => (
          <div key={i} className="contents">
            <dt>
              {TENDER_LABEL[p.type]}
              {p.type === "card" ? ` ••${p.last4}` : p.type === "gift_card" ? ` ••${p.last4}` : p.type === "upi_qr" && p.status === "refund_due" ? " (being refunded)" : ""}
            </dt>
            <dd className="text-right">{formatINR(p.amount)}</dd>
          </div>
        ))}
      </dl>
      <footer className="mt-1 border-t border-dashed border-black pt-1 text-center">
        <p>For {seller.legalName} · Authorised signatory</p>
      </footer>
    </article>
  );
}
