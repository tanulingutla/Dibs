import { cssFont, formatRange, type ResumeStyle, type VaultRecord } from "@earlybird/shared";
import type { ResumeHeader } from "../data/vault";

export interface PrintableResume {
  header: ResumeHeader;
  style: ResumeStyle;
  sections: { kind: "experience" | "project" | "education"; items: { record: VaultRecord; bullets: string[] }[] }[];
  skills: string[];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const TITLES = { experience: "Experience", project: "Projects", education: "Education" };

export function resumeHtml(r: PrintableResume, title: string): string {
  const h = r.header;
  const st = r.style;
  const head = (t: string) => (st.headingUpper ? t.toUpperCase() : t);
  const sections = st.sectionOrder
    .map((k) => {
      if (k === "skills") return r.skills.length ? `<section><h2>${head("Skills")}</h2><p>${esc(r.skills.join(", "))}</p></section>` : "";
      const s = r.sections.find((x) => x.kind === k);
      if (!s || !s.items.length) return "";
      return `<section><h2>${head(TITLES[k])}</h2>${s.items
        .map(
          ({ record: x, bullets }) => `<div class="e"><div class="eh"><span><b>${esc(x.title)}</b>${x.org ? `, ${esc(x.org)}` : ""}</span><span>${esc(formatRange(x.start, x.end, st.dateFormat))}</span></div>${
            x.location && x.kind !== "education" ? `<div class="loc">${esc(x.location)}</div>` : ""
          }${bullets.length ? `<ul>${bullets.map((b) => `<li><span class="g">${esc(st.bullet)}</span><span>${esc(b)}</span></li>`).join("")}</ul>` : ""}</div>`,
        )
        .join("")}</section>`;
    })
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { size: letter; margin: ${st.margin}in; }
* { box-sizing: border-box; }
body { font: ${st.bodySize}pt/1.32 ${cssFont(st)}; color: #111; margin: 0; }
h1 { font-size: ${st.nameSize}pt; margin: 0 0 2pt; text-align: ${st.nameAlign}; line-height: 1.15; }
.contact { color: #333; margin: 0 0 6pt; text-align: ${st.nameAlign}; }
h2 { font-size: ${st.headingSize}pt; font-weight: ${st.headingBold ? 700 : 500}; letter-spacing: .04em; ${st.headingRule ? "border-bottom: 1px solid #888;" : ""} margin: 8pt 0 3pt; padding-bottom: 1pt; }
.e { margin: 0 0 4pt; break-inside: avoid; }
.eh { display: flex; justify-content: space-between; gap: 8pt; }
.loc { color: #444; font-size: .92em; }
ul { list-style: none; margin: 1pt 0 0; padding: 0; }
li { display: grid; grid-template-columns: 12pt 1fr; margin: 0 0 1pt; }
p { margin: 0; }
</style></head><body>
<h1>${esc(h.name || "")}</h1>
<p class="contact">${esc([h.email, h.phone, h.location, ...h.links].filter(Boolean).join(st.contactSep))}</p>
${sections}
</body></html>`;
}

/** Opens the browser's print dialog for the resume (choose "Save as PDF"). Works in the side panel and the web app. */
export function printResume(r: PrintableResume, title: string) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  Object.assign(iframe.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0" });
  iframe.srcdoc = resumeHtml(r, title);
  iframe.onload = () => {
    const w = iframe.contentWindow!;
    w.focus();
    w.print();
    setTimeout(() => iframe.remove(), 60_000);
  };
  document.body.appendChild(iframe);
}
