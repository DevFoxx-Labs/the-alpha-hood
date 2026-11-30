import { QRCodeSVG } from "qrcode.react";
import { barWidth, code128 } from "@/lib/codes/barcode";
import { formatINR } from "@/lib/format";
import { type HangTagInfo, LABEL_PADDING_MM, type LabelLine, moduleMm, QUIET_MODULES, TEMPLATE_SPECS, type LabelTemplate } from "@/lib/codes/label-types";

/**
 * CODE-20/31: one barcode label, drawn at its real size in millimetres. Bars are data (SVG rects), not an icon; every
 * module is a whole number of printer dots so a thermal printer prints crisp bars. Text is rendered by React
 * (escaped) — no HTML strings. Black on white, square corners, Inter, no volt / red (DESIGN.md + BARCODES.md CODE-31).
 */
export function Code128Svg({ value, availableMm, heightMm, dpi }: { value: string; availableMm: number; heightMm: number; dpi: number }) {
  const bars = code128(value);
  const modules = barWidth(bars);
  const m = moduleMm(modules, availableMm, dpi);
  if (m === null) return <span style={{ fontSize: "2mm" }}>Code too long for this label</span>;
  const total = modules + 2 * QUIET_MODULES;
  let x = QUIET_MODULES;
  const rects: { x: number; w: number }[] = [];
  for (const b of bars) {
    if (b.dark) rects.push({ x, w: b.modules });
    x += b.modules;
  }
  return (
    <svg
      role="img"
      aria-label={`Barcode ${value}`}
      width={`${(total * m).toFixed(3)}mm`}
      height={`${heightMm}mm`}
      viewBox={`0 0 ${total} 10`}
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      style={{ display: "block" }}
    >
      <rect x={0} y={0} width={total} height={10} fill="#fff" />
      {rects.map((r, i) => (
        <rect key={i} x={r.x} y={0} width={r.w} height={10} fill="#000" />
      ))}
    </svg>
  );
}

export function BarcodeLabel({ line, template }: { line: LabelLine; template: LabelTemplate }) {
  const t = TEMPLATE_SPECS[template];
  const small = t.widthMm < 45;
  const pad = LABEL_PADDING_MM(template);
  if (line.kind === "rack") {
    // CODE-32: a rack / bin label — the rack name is what people read; the barcode starts that rack's count.
    return (
      <div className="barcode-label" style={{ width: `${t.widthMm}mm`, height: `${t.heightMm}mm`, padding: `${pad}mm`, boxSizing: "border-box", background: "#fff", color: "#000", fontFamily: "Inter, Arial, sans-serif", display: "flex", flexDirection: "column", justifyContent: "space-between", overflow: "hidden" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "1mm" }}>
          <div style={{ fontSize: small ? "1.8mm" : "2.1mm", fontWeight: 700, letterSpacing: "0.1em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>RACK · {line.title}</div>
          <div style={{ fontSize: small ? "5mm" : "6mm", fontWeight: 800 }}>{line.size}</div>
        </div>
        <Code128Svg value={line.sku} availableMm={t.widthMm - 2 * pad} heightMm={small ? 6 : 8} dpi={t.dpi} />
        <div style={{ fontSize: small ? "2mm" : "2.4mm", fontFamily: "ui-monospace, Menlo, Consolas, monospace" }}>{line.sku}</div>
      </div>
    );
  }
  return (
    <div
      className="barcode-label"
      style={{
        width: `${t.widthMm}mm`,
        height: `${t.heightMm}mm`,
        padding: `${pad}mm`,
        boxSizing: "border-box",
        background: "#fff",
        color: "#000",
        fontFamily: "Inter, Arial, sans-serif",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        overflow: "hidden",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1mm" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: small ? "1.8mm" : "2.1mm", fontWeight: 700, letterSpacing: "0.12em" }}>THE ALPHA HOOD</div>
          <div style={{ fontSize: small ? "2mm" : "2.4mm", lineHeight: 1.15, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{line.title}</div>
          {/* Colour on its own line: a long title may be cut, the colour never is (pickers check size + colour). */}
          <div style={{ fontSize: small ? "2mm" : "2.4mm", lineHeight: 1.15, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{line.colour}</div>
        </div>
        {/* The size is the biggest text: it is what pickers and customers check. */}
        <div style={{ textAlign: "right", lineHeight: 1 }}>
          <div style={{ fontSize: "1.6mm", fontWeight: 600 }}>SIZE</div>
          <div style={{ fontSize: small ? "4.4mm" : "5.4mm", fontWeight: 800 }}>{line.size}</div>
        </div>
      </div>
      <Code128Svg value={line.sku} availableMm={t.widthMm - 2 * pad} heightMm={small ? 6 : 8} dpi={t.dpi} />
      <div style={{ fontSize: small ? "2mm" : "2.4mm", fontFamily: "ui-monospace, Menlo, Consolas, monospace", letterSpacing: "0.04em" }}>{line.sku}</div>
    </div>
  );
}

/** Print CSS for a template: exact page size, no margins, one thermal label per page or the A4 65-up grid. */
export function labelPrintCss(template: LabelTemplate): string {
  const t = TEMPLATE_SPECS[template];
  const sheet = t.across > 1;
  return sheet
    ? `@page{size:A4;margin:${t.marginTopMm}mm ${t.marginLeftMm}mm}
       .label-sheet{display:grid;grid-template-columns:repeat(${t.across},${t.widthMm}mm);grid-auto-rows:${t.heightMm}mm}
       .label-sheet>.barcode-label{break-inside:avoid}`
    : `@page{size:${t.widthMm}mm ${t.heightMm}mm;margin:0}
       .label-sheet>.barcode-label{break-after:page;page-break-after:always}`;
}

/**
 * CODE-31 retail hang tag (50 × 75 mm). MRP incl. of all taxes and the Legal Metrology declarations come from the
 * catalogue and the store's legal settings on the server (placeholders are refused there). QR (CODE-22: error
 * correction M, quiet zone 4 modules, ≥ 15 mm) opens `/q/<size SKU>` — no personal data, no order number.
 * Declarations need the CA / lawyer's confirmation (BARCODES.md §12 Q6).
 */
export function HangTag({ line, hang }: { line: LabelLine; hang: HangTagInfo }) {
  const t = TEMPLATE_SPECS["hang-300"];
  const pad = 3;
  const g = line.legal;
  const by = g?.importer ? `Imported & marketed by: ${g.importer}` : `Mfd. & marketed by: ${g?.manufacturer ?? ""}`;
  return (
    <div
      className="barcode-label"
      style={{ width: `${t.widthMm}mm`, height: `${t.heightMm}mm`, padding: `${pad}mm`, boxSizing: "border-box", background: "#fff", color: "#000", fontFamily: "Inter, Arial, sans-serif", display: "flex", flexDirection: "column", gap: "1.6mm", overflow: "hidden" }}
    >
      <div style={{ fontSize: "2.6mm", fontWeight: 800, letterSpacing: "0.14em" }}>THE ALPHA HOOD</div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1.5mm" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: "2.8mm", lineHeight: 1.2 }}>{line.title}</div>
          <div style={{ fontSize: "2.8mm", lineHeight: 1.2, fontWeight: 700 }}>{line.colour}</div>
        </div>
        <div style={{ textAlign: "right", lineHeight: 1 }}>
          <div style={{ fontSize: "1.9mm", fontWeight: 600 }}>SIZE</div>
          <div style={{ fontSize: "7mm", fontWeight: 800 }}>{line.size}</div>
        </div>
      </div>
      <Code128Svg value={line.sku} availableMm={t.widthMm - 2 * pad} heightMm={9} dpi={t.dpi} />
      <div style={{ fontSize: "2.3mm", fontFamily: "ui-monospace, Menlo, Consolas, monospace" }}>{line.sku}</div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "2mm" }}>
        <div>
          <div style={{ fontSize: "3.6mm", fontWeight: 800 }}>MRP {formatINR(line.mrp)}</div>
          <div style={{ fontSize: "2mm" }}>(Incl. of all taxes)</div>
        </div>
        <div style={{ width: "16mm", height: "16mm", flexShrink: 0 }}>
          <QRCodeSVG value={`${hang.qrBase}${line.sku}`} level="M" marginSize={4} style={{ width: "100%", height: "100%", display: "block" }} title={`Product link ${line.sku}`} />
        </div>
      </div>
      <div style={{ fontSize: "1.85mm", lineHeight: 1.3 }}>
        <div>Net qty: {g?.netQuantity} · Mfd./Imp.: {hang.mfd}</div>
        <div>{by}</div>
        {g?.packer ? <div>Packed by: {g.packer}</div> : null}
        <div>Country of origin: {g?.countryOfOrigin}</div>
        <div>Customer care: {hang.care}</div>
      </div>
    </div>
  );
}
