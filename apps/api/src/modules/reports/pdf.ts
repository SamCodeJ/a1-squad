import PDFDocument from "pdfkit";
import { lightTheme as T } from "@a1/theme";

export interface ReadinessPdfData {
  nickname: string;
  examName: string;
  generatedOn: string;
  verdictTitle: string;
  verdictMessage: string;
  reasons: string[];
  rangeText: string | null;
  basisText: string;
  note: string;
  targetText: string | null;
  gapText: string | null;
  mocks: { date: string; kind: string; percent: number; counts: boolean }[];
  weakTopics: { name: string; subject: string; accuracy: number; recoverable: number }[];
}

const BRAND = T.primary;
const INK = T.textPrimary;
const MUTED = T.textSecondary;

/** A one-page readiness summary a student can show a parent or teacher. Built-in fonts only (no â‚¦ glyph), so no marks are quoted in naira. */
export function renderReadinessPdf(d: ReadinessPdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, info: { Title: "A1 Squad readiness report", Author: "A1 Squad" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.rect(0, 0, doc.page.width, 70).fill(BRAND);
    doc.fillColor(T.onPrimary).fontSize(22).font("Helvetica-Bold").text("A1 Squad", 48, 22);
    doc.fontSize(11).font("Helvetica").text("Readiness report", 48, 48);

    doc.fillColor(INK).fontSize(11).font("Helvetica").text(`${d.nickname}  |  ${d.examName}  |  ${d.generatedOn}`, 48, 90);

    doc.moveDown(1.2).fontSize(18).font("Helvetica-Bold").fillColor(BRAND).text(d.verdictTitle);
    doc.moveDown(0.3).fontSize(12).font("Helvetica").fillColor(INK).text(d.verdictMessage);
    for (const r of d.reasons) doc.moveDown(0.2).fontSize(10.5).fillColor(MUTED).text(`- ${r}`);

    doc.moveDown(1).fontSize(13).font("Helvetica-Bold").fillColor(INK).text("Predicted score (beta)");
    doc.moveDown(0.2).fontSize(12).font("Helvetica").text(d.rangeText ?? "No prediction yet. Take a full timed mock.");
    doc.fontSize(10).fillColor(MUTED).text(d.basisText);
    if (d.targetText) doc.moveDown(0.3).fontSize(11).fillColor(INK).text(d.targetText);
    if (d.gapText) doc.fontSize(11).fillColor(INK).text(d.gapText);

    doc.moveDown(1).fontSize(13).font("Helvetica-Bold").fillColor(INK).text("Recent tests");
    doc.font("Helvetica").fontSize(10.5).fillColor(INK);
    if (d.mocks.length === 0) doc.moveDown(0.2).fillColor(MUTED).text("No finished tests yet.");
    for (const m of d.mocks) doc.moveDown(0.2).text(`${m.date}   ${m.kind}   ${m.percent}%   ${m.counts ? "counts toward prediction" : "does not count toward prediction"}`);

    doc.moveDown(1).fontSize(13).font("Helvetica-Bold").fillColor(INK).text("Where to work first");
    doc.font("Helvetica").fontSize(10.5);
    if (d.weakTopics.length === 0) doc.moveDown(0.2).fillColor(MUTED).text("Nothing stands out yet. Keep practising.");
    for (const t of d.weakTopics) doc.moveDown(0.2).fillColor(INK).text(`${t.name} (${t.subject}) - ${t.accuracy}% right so far, about ${t.recoverable} marks to gain`);

    doc.moveDown(1.5).fontSize(9).fillColor(MUTED).text(d.note, { width: doc.page.width - 96 });
    doc.end();
  });
}
