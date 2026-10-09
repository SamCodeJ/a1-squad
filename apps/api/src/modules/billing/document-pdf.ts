import PDFDocument from "pdfkit";
import { lightTheme as T } from "@a1/theme";

export interface DocumentPdf {
  kind: "Receipt" | "Invoice";
  number: string;
  date: string;
  /** Who it is billed to / paid by. */
  party: string;
  lines: { label: string; amount: string }[];
  totalLabel: string;
  total: string;
  status: string;
  footnotes: string[];
}

/**
 * Receipts and invoices. The built-in PDF fonts have no naira sign, so amounts are written "NGN 6,500.00"
 * by the caller. Colours come from the shared theme tokens.
 */
export function renderDocumentPdf(d: DocumentPdf): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, info: { Title: `${d.kind} ${d.number}`, Author: "A1 Squad" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.rect(0, 0, doc.page.width, 70).fill(T.primary);
    doc.fillColor(T.onPrimary).fontSize(22).font("Helvetica-Bold").text("A1 Squad", 48, 22);
    doc.fontSize(11).font("Helvetica").text(`${d.kind}  ${d.number}`, 48, 48);

    doc.fillColor(T.textPrimary).fontSize(11).font("Helvetica").text(`Date: ${d.date}`, 48, 92);
    doc.text(`${d.kind === "Receipt" ? "Paid by" : "Billed to"}: ${d.party}`);
    doc.text(`Status: ${d.status}`);

    doc.moveDown(1.2).fontSize(12).font("Helvetica-Bold").text("Details");
    doc.font("Helvetica").fontSize(11);
    for (const l of d.lines) {
      const y = doc.y + 6;
      doc.fillColor(T.textPrimary).text(l.label, 48, y, { width: 370 });
      doc.text(l.amount, 420, y, { width: 127, align: "right" });
    }
    doc.moveDown(1);
    const y = doc.y + 4;
    doc.moveTo(48, y).lineTo(547, y).strokeColor(T.textSecondary).lineWidth(0.5).stroke();
    doc.font("Helvetica-Bold").fontSize(12).fillColor(T.textPrimary).text(d.totalLabel, 48, y + 8, { width: 370 });
    doc.text(d.total, 420, y + 8, { width: 127, align: "right" });

    doc.font("Helvetica").fontSize(9).fillColor(T.textSecondary);
    doc.text(d.footnotes.join("\n"), 48, y + 50, { width: 499 });
    doc.end();
  });
}

/** 650000 -> "NGN 6,500.00" */
export function ngn(kobo: number): string {
  const sign = kobo < 0 ? "-" : "";
  const abs = Math.abs(kobo);
  const naira = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}NGN ${naira}.${String(abs % 100).padStart(2, "0")}`;
}
