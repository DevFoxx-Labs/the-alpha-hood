import { Code128Svg } from "@/components/labels/barcode-label";
import { formatINR } from "@/lib/format";
import { amountInWords, type PosSale, TENDER_LABEL } from "@/lib/pos/sale-types";

/**
 * POS-BILL-01/03: the tax invoice / receipt of a counter sale, drawn from the bill's own snapshot (never the live
 * catalogue). 80 mm wide for a thermal printer; black on white; text is React-escaped. Layout per POS.md §8 —
 * the CA must confirm it before the first real bill (docs/owner-todo.md). Not legal advice.
 */
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** Everything below MRP on a line: sale price + offers (shown as discount, never as a lowered MRP). */
const discountOf = (l: PosSale["lines"][number]) => (l.unitMrp - l.unitPrice) * l.qty + l.discount;

export function Receipt({ sale, duplicate = false }: { sale: PosSale; duplicate?: boolean }) {
  const t = sale.totals;
  const cash = sale.tenders.find((x) => x.type === "cash");
  return (
    <article className="pos-receipt mx-auto w-full max-w-[80mm] bg-white p-3 font-mono text-[11px] leading-snug text-black" aria-label={`Bill ${sale.number}`}>
      <header className="text-center">
        <p className="text-[13px] font-bold">{sale.seller.legalName}</p>
        <p>{sale.seller.storeName}</p>
        <p>{sale.seller.address}</p>
        {sale.seller.phone ? <p>Phone {sale.seller.phone}</p> : null}
        <p className="font-bold">GSTIN {sale.seller.gstin}</p>
        <p className="mt-1 border-y border-dashed border-black py-0.5 font-bold">TAX INVOICE</p>
        {duplicate ? <p className="mt-1 border border-black py-0.5 font-bold">DUPLICATE COPY</p> : null}
        {sale.offline ? <p className="mt-1 border border-dashed border-black py-0.5 font-bold">OFFLINE BILL · cash</p> : null}
        {sale.status === "voided" ? (
          <p className="mt-1 border-2 border-black py-0.5 text-[13px] font-bold">
            VOID — CANCELLED BILL{sale.void ? ` (${sale.void.reason})` : ""}
          </p>
        ) : null}
      </header>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2">
        <dt>Bill no.</dt>
        <dd className="text-right font-bold">{sale.number}</dd>
        <dt>Date</dt>
        <dd className="text-right">{when(sale.createdAt)}</dd>
        <dt>Place of supply</dt>
        <dd className="text-right">{sale.placeOfSupply}</dd>
        <dt>Reverse charge</dt>
        <dd className="text-right">No</dd>
        <dt>Cashier</dt>
        <dd className="text-right">{sale.cashierName}</dd>
        {[...new Set(sale.lines.map((l) => l.salespersonName).filter(Boolean))].filter((n) => n !== sale.cashierName).length ? (
          <>
            <dt>Served by</dt>
            <dd className="text-right">{[...new Set(sale.lines.map((l) => l.salespersonName).filter(Boolean))].join(", ")}</dd>
          </>
        ) : null}
        {sale.customer ? (
          <>
            <dt>Customer</dt>
            <dd className="text-right">
              {sale.customer.firstName ? `${sale.customer.firstName} · ` : ""}
              {sale.customer.maskedPhone}
            </dd>
          </>
        ) : null}
      </dl>
      {sale.buyer ? (
        <div className="mt-1 border-t border-dashed border-black pt-1">
          <p className="font-bold">Bill to (B2B)</p>
          <p className="break-words">{sale.buyer.legalName}</p>
          <p className="break-words">{sale.buyer.address}</p>
          <p>
            GSTIN {sale.buyer.gstin} · {sale.buyer.state}
          </p>
        </div>
      ) : null}
      <table className="mt-1 w-full border-t border-dashed border-black">
        <thead>
          <tr className="text-left">
            <th className="font-normal">Item</th>
            <th className="text-right font-normal">Qty</th>
            <th className="text-right font-normal">Amount</th>
          </tr>
        </thead>
        <tbody>
          {sale.lines.map((l, i) => (
            <tr key={i} className="align-top">
              <td className="py-0.5 pr-1">
                <span className="block break-words">{l.title}</span>
                <span className="block">
                  {l.colour} · {l.size} · HSN {l.hsn}
                </span>
                <span className="block">
                  MRP {formatINR(l.unitMrp)}
                  {discountOf(l) > 0 ? ` · Disc ${formatINR(discountOf(l))}` : ""}
                </span>
                <span className="block">
                  Taxable {formatINR(l.taxable)} · GST {l.gstRate}% (CGST {formatINR(l.cgst)} + SGST {formatINR(l.sgst)})
                </span>
              </td>
              <td className="py-0.5 text-right">{l.qty}</td>
              <td className="py-0.5 text-right">{formatINR(l.net)}</td>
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
        {sale.coupon ? (
          <>
            <dt>Coupon {sale.coupon.code}</dt>
            <dd className="text-right">−{formatINR(sale.coupon.discount)}</dd>
          </>
        ) : null}
        {sale.manual ? (
          <>
            <dt>Store discount{sale.manual.approverName ? ` (approved: ${sale.manual.approverName})` : ""}</dt>
            <dd className="text-right">−{formatINR(sale.manual.total)}</dd>
          </>
        ) : null}
        {t.roundOff ? (
          <>
            <dt>Rounded off</dt>
            <dd className="text-right">{formatINR(t.roundOff)}</dd>
          </>
        ) : null}
        <dt className="text-[13px] font-bold">TOTAL ({t.items} items)</dt>
        <dd className="text-right text-[13px] font-bold">{formatINR(t.payable)}</dd>
      </dl>
      <p className="mt-0.5">{amountInWords(t.payable)}</p>
      <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-2 border-t border-dashed border-black pt-1">
        {sale.tenders.map((x, i) => (
          <div key={i} className="contents">
            <dt>
              {TENDER_LABEL[x.type]}
              {x.type === "card" ? ` ••${x.last4} · RRN ${x.rrn}` : x.type === "upi_edc" ? ` · RRN ${x.rrn}` : x.type === "upi_qr" ? " · confirmed by the bank" : x.type === "gift_card" ? ` ••${x.last4}` : x.type === "coins" ? ` (${x.coins})` : ""}
            </dt>
            <dd className="text-right">{formatINR(x.type === "cash" ? x.tendered : x.amount)}</dd>
          </div>
        ))}
        {cash && cash.type === "cash" && cash.change > 0 ? (
          <>
            <dt className="font-bold">Change</dt>
            <dd className="text-right font-bold">{formatINR(cash.change)}</dd>
          </>
        ) : null}
      </dl>
      {t.savings > 0 ? <p className="mt-1 text-center font-bold">You saved {formatINR(t.savings)}</p> : null}
      <div className="mt-2 flex justify-center">
        <Code128Svg value={sale.number} availableMm={60} heightMm={9} dpi={203} />
      </div>
      <p className="text-center">{sale.number}</p>
      <footer className="mt-1 border-t border-dashed border-black pt-1 text-center">
        <p>For {sale.seller.legalName} · Authorised signatory</p>
        {sale.seller.grievance ? <p>Questions or complaints: {sale.seller.grievance}</p> : null}
        <p>Keep this bill for returns and exchanges.</p>
        <p>
          {sale.customer ? "Your number is used for this bill, returns and your account. " : ""}How we use personal data: {sale.seller.privacyUrl ?? "/privacy"}
        </p>
      </footer>
    </article>
  );
}
