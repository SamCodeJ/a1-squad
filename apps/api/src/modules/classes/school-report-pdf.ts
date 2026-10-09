import PDFDocument from "pdfkit";
import { lightTheme as T } from "@a1/theme";

export interface SchoolReportClass {
  name: string;
  exam: string;
  members: number;
  shared: number;
  averageMid: number | null;
  averageLow: number | null;
  averageHigh: number | null;
  highRisk: number;
  readyWithWork: number;
  ready: number;
  notEnoughData: number;
  weakestTopics: string[];
}

export interface SchoolReport {
  school: string;
  date: string;
  seatsUsed: number;
  seatsPurchased: number | null;
  classes: SchoolReportClass[];
}

/** Termly report for a school: class by class, counting only students who share results with the school. */
export function renderSchoolReportPdf(r: SchoolReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, info: { Title: `Term report - ${r.school}`, Author: "A1 Squad" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.rect(0, 0, doc.page.width, 70).fill(T.primary);
    doc.fillColor(T.onPrimary).fontSize(22).font("Helvetica-Bold").text("A1 Squad", 48, 22);
    doc.fontSize(11).font("Helvetica").text("Term report for schools (beta predictions)", 48, 48);

    doc.fillColor(T.textPrimary).fontSize(14).font("Helvetica-Bold").text(r.school, 48, 92);
    doc.fontSize(10).font("Helvetica").fillColor(T.textSecondary).text(`Prepared ${r.date}. Seats in use: ${r.seatsUsed}${r.seatsPurchased === null ? "" : ` of ${r.seatsPurchased}`}.`);
    doc.moveDown(0.3).text("Only students who share their results with the school are counted. Predicted scores are estimates, not guarantees.");

    for (const c of r.classes) {
      if (doc.y > 650) doc.addPage();
      doc.moveDown(1).fillColor(T.textPrimary).font("Helvetica-Bold").fontSize(12).text(`${c.name} (${c.exam})`);
      doc.font("Helvetica").fontSize(10);
      doc.text(`Students: ${c.members}   Sharing results: ${c.shared}`);
      if (c.shared === 0) {
        doc.fillColor(T.textSecondary).text("No results are shared with the school for this class yet.");
        continue;
      }
      doc.text(c.averageMid === null ? "Average predicted score: not enough mocks taken yet." : `Average predicted score: ${c.averageMid} (range ${c.averageLow} to ${c.averageHigh}).`);
      doc.text(`Ready: ${c.ready}   Ready with work: ${c.readyWithWork}   High risk: ${c.highRisk}   Not enough data: ${c.notEnoughData}`);
      if (c.weakestTopics.length) doc.text(`Weakest topics: ${c.weakestTopics.join("; ")}`);
    }
    doc.end();
  });
}
