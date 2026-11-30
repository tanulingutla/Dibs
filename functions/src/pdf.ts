/**
 * Render an automatic resume (shared/src/autoresume.ts) to a one-page PDF in the user's own resume
 * style: serif or sans (closest standard PDF font), their sizes, heading case and rule, bullet glyph,
 * contact separator, name alignment, margins and section order. Real text, ATS-readable.
 */
import PDFDocument from "pdfkit";
import { pdfFontFamily, type AutoResume, type AutoResumeEntry, type SectionKey } from "../../shared/src/index";

const INK = "#111111";
const MUTED = "#444444";
const TITLES: Record<SectionKey, string> = { experience: "Experience", project: "Projects", education: "Education", skills: "Skills" };

export function resumePdf(r: AutoResume): Promise<Buffer> {
  return renderResume(r).then((x) => x.pdf);
}

/** Render and report whether everything fit on the page. */
export function renderResume(r: AutoResume): Promise<{ pdf: Buffer; overflow: boolean }> {
  let overflow = false;
  const st = r.style;
  const margin = st.margin * 72;
  const font = pdfFontFamily(st);
  // Standard fonts can't draw every glyph; fall back to a plain bullet for unusual ones.
  const bullet = /^[•\-*–·]$/.test(st.bullet) ? st.bullet : "•";
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margins: { top: margin, bottom: margin, left: margin, right: margin }, info: { Title: `${r.contact.name}: resume`, Author: r.contact.name } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve({ pdf: Buffer.concat(chunks), overflow }));
    doc.on("error", reject);
    const width = doc.page.width - margin * 2;
    const bottom = doc.page.height - margin;
    const fits = (h: number) => {
      const ok = doc.y + h <= bottom;
      if (!ok) overflow = true;
      return ok;
    };
    const body = st.bodySize;

    // Header
    doc.font(font.bold).fontSize(st.nameSize).fillColor(INK).text(r.contact.name || " ", margin, doc.y, { width, align: st.nameAlign });
    const contact = [r.contact.email, r.contact.phone, r.contact.location, ...(r.contact.links ?? [])].filter(Boolean).join(st.contactSep);
    if (contact) doc.moveDown(0.1).font(font.regular).fontSize(body - 0.5).fillColor(MUTED).text(contact, margin, doc.y, { width, align: st.nameAlign });
    doc.moveDown(0.4);

    const heading = (label: string) => {
      if (!fits(st.headingSize * 3)) return false;
      doc.moveDown(0.3).font(st.headingBold ? font.bold : font.regular).fontSize(st.headingSize).fillColor(INK);
      doc.text(st.headingUpper ? label.toUpperCase() : label, margin, doc.y, { width, characterSpacing: 0.4 });
      if (st.headingRule) {
        const y = doc.y + 1.5;
        doc.moveTo(margin, y).lineTo(margin + width, y).lineWidth(0.6).strokeColor("#888888").stroke();
      }
      doc.moveDown(0.3);
      return true;
    };

    const item = (e: AutoResumeEntry) => {
      if (!fits(body * 2.6)) return;
      const top = doc.y;
      const dateW = 140;
      doc.font(font.bold).fontSize(body + 0.5).fillColor(INK).text([e.title, e.org].filter(Boolean).join(", "), margin, top, { width: width - dateW });
      const afterTitle = doc.y;
      if (e.dates) doc.font(font.regular).fontSize(body).fillColor(MUTED).text(e.dates, margin + width - dateW, top + 0.5, { width: dateW, align: "right" });
      doc.y = Math.max(afterTitle, doc.y);
      if (e.location && e.lines.length) doc.font(font.regular).fontSize(body - 0.5).fillColor(MUTED).text(e.location, margin, doc.y, { width });
      for (const line of e.lines) {
        doc.font(font.regular).fontSize(body);
        const h = doc.heightOfString(line, { width: width - 12 });
        if (!fits(h + 1)) break;
        const y = doc.y;
        doc.fillColor(INK).text(bullet, margin + 1, y, { width: 10, lineBreak: false });
        doc.text(line, margin + 12, y, { width: width - 12 });
      }
      doc.moveDown(0.35);
    };

    for (const key of st.sectionOrder) {
      if (key === "skills") {
        if (r.skills.length && heading(TITLES.skills)) doc.font(font.regular).fontSize(body).fillColor(INK).text(r.skills.join(", "), margin, doc.y, { width });
        continue;
      }
      const list = key === "experience" ? r.experience : key === "project" ? r.projects : r.education;
      if (!list.length) continue;
      if (!heading(TITLES[key])) break;
      list.forEach(item);
    }
    doc.end();
  });
}
