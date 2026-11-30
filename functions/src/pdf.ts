/**
 * Render an automatic resume (shared/src/autoresume.ts) to a one-page PDF: single column, standard font,
 * real text (selectable, ATS-readable), no colors or graphics.
 */
import PDFDocument from "pdfkit";
import type { AutoResume, AutoResumeEntry } from "../../shared/src/index";

const MARGIN = 48;
const INK = "#111111";
const MUTED = "#555555";

export function resumePdf(r: AutoResume): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN }, info: { Title: `${r.contact.name}: resume`, Author: r.contact.name } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const width = doc.page.width - MARGIN * 2;
    const bottom = doc.page.height - MARGIN;
    const fits = (h: number) => doc.y + h <= bottom;

    // Header
    doc.font("Helvetica-Bold").fontSize(20).fillColor(INK).text(r.contact.name || " ", { width });
    const contact = [r.contact.email, r.contact.phone, r.contact.location, ...(r.contact.links ?? [])].filter(Boolean).join("  ·  ");
    if (contact) doc.moveDown(0.15).font("Helvetica").fontSize(9.5).fillColor(MUTED).text(contact, { width });
    doc.moveDown(0.6);

    const heading = (label: string) => {
      if (!fits(40)) return false;
      doc.moveDown(0.35).font("Helvetica-Bold").fontSize(10.5).fillColor(INK).text(label.toUpperCase(), { width, characterSpacing: 0.6 });
      const y = doc.y + 2;
      doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).lineWidth(0.6).strokeColor("#999999").stroke();
      doc.moveDown(0.35);
      return true;
    };

    const item = (e: AutoResumeEntry) => {
      if (!fits(30)) return;
      const top = doc.y;
      const titleLine = [e.title, e.org].filter(Boolean).join(", ");
      doc.font("Helvetica-Bold").fontSize(10.5).fillColor(INK).text(titleLine, MARGIN, top, { width: width - 130 });
      const afterTitle = doc.y;
      if (e.dates) doc.font("Helvetica").fontSize(9.5).fillColor(MUTED).text(e.dates, MARGIN + width - 130, top + 1, { width: 130, align: "right" });
      doc.y = Math.max(afterTitle, doc.y);
      doc.x = MARGIN;
      if (e.location) doc.font("Helvetica").fontSize(9.5).fillColor(MUTED).text(e.location, { width });
      for (const line of e.lines) {
        const h = doc.font("Helvetica").fontSize(10).heightOfString(line, { width: width - 12 });
        if (!fits(h + 2)) break;
        doc.fillColor(INK).text("•", MARGIN + 2, doc.y, { continued: false, width: 10 });
        doc.moveUp();
        doc.text(line, MARGIN + 12, doc.y, { width: width - 12 });
      }
      doc.x = MARGIN;
      doc.moveDown(0.45);
    };

    for (const [label, list] of [["Experience", r.experience], ["Projects", r.projects], ["Education", r.education]] as const) {
      if (!list.length) continue;
      if (!heading(label)) break;
      list.forEach(item);
    }
    if (r.skills.length && heading("Skills")) {
      doc.font("Helvetica").fontSize(10).fillColor(INK).text(r.skills.join(", "), MARGIN, doc.y, { width });
    }
    doc.end();
  });
}
