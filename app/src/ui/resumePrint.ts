import type { VaultRecord } from "@earlybird/shared";
import type { ResumeHeader } from "../data/vault";

export interface PrintableResume {
  header: ResumeHeader;
  sections: { kind: "experience" | "project" | "education"; items: { record: VaultRecord; bullets: string[] }[] }[];
  skills: string[];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const TITLES = { experience: "Experience", project: "Projects", education: "Education" };

export function resumeHtml(r: PrintableResume, title: string): string {
  const h = r.header;
  const sections = r.sections
    .filter((s) => s.items.length)
    .map(
      (s) => `<section><h2>${TITLES[s.kind]}</h2>${s.items
        .map(
          ({ record: x, bullets }) => `<div class="e"><div class="eh"><span><b>${esc(x.title)}</b>${x.org ? ` · ${esc(x.org)}` : ""}${x.location ? ` · ${esc(x.location)}` : ""}</span><span>${esc([x.start, x.end].filter(Boolean).join(" – "))}</span></div>${
            bullets.length ? `<ul>${bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""
          }</div>`,
        )
        .join("")}</section>`,
    )
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { size: letter; margin: 0.5in 0.6in; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.35 "Calibri", "Segoe UI", Arial, sans-serif; color: #111; margin: 0; }
h1 { font-size: 20pt; margin: 0 0 2pt; letter-spacing: -0.01em; }
.contact { color: #333; margin: 0 0 8pt; font-size: 9.5pt; }
h2 { font-size: 10.5pt; text-transform: uppercase; letter-spacing: .08em; border-bottom: 1px solid #999; margin: 9pt 0 4pt; padding-bottom: 1pt; }
.e { margin: 0 0 5pt; break-inside: avoid; }
.eh { display: flex; justify-content: space-between; gap: 8pt; }
ul { margin: 2pt 0 0 14pt; padding: 0; }
li { margin: 0 0 1.5pt; }
p { margin: 0; }
</style></head><body>
<h1>${esc(h.name || "")}</h1>
<p class="contact">${esc([h.email, h.phone, h.location, ...h.links].filter(Boolean).join("  ·  "))}</p>
${sections}
${r.skills.length ? `<section><h2>Skills</h2><p>${esc(r.skills.join(", "))}</p></section>` : ""}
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
