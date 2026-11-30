/**
 * The look of the user's own resume (captured from the PDF they upload), applied to every resume Dibs
 * makes: in-app preview, Export PDF, and the PDFs attached to alert emails. Plus a line-budget planner
 * so a resume fills one page without spilling over.
 */

export type SectionKey = "experience" | "project" | "education" | "skills";
export type DateFormat = "Mon YYYY" | "Month YYYY" | "MM/YYYY" | "YYYY-MM" | "YYYY";

export interface ResumeStyle {
  /** Font family name as found in the PDF (e.g. "Calibri", "Times New Roman"), or "" for the default. */
  fontName: string;
  serif: boolean;
  /** Point sizes. */
  bodySize: number;
  nameSize: number;
  headingSize: number;
  headingUpper: boolean;
  headingBold: boolean;
  headingRule: boolean;
  nameAlign: "left" | "center";
  bullet: string;
  dateFormat: DateFormat;
  contactSep: string;
  /** Page margin in inches. */
  margin: number;
  sectionOrder: SectionKey[];
  /** Where the style came from. */
  source: "default" | "uploaded";
}

export const DEFAULT_RESUME_STYLE: ResumeStyle = {
  fontName: "",
  serif: false,
  bodySize: 10.5,
  nameSize: 20,
  headingSize: 11,
  headingUpper: true,
  headingBold: true,
  headingRule: true,
  nameAlign: "left",
  bullet: "•",
  dateFormat: "Mon YYYY",
  contactSep: "  ·  ",
  margin: 0.6,
  sectionOrder: ["experience", "project", "education", "skills"],
  source: "default",
};

/** Keep stored styles sane (they come from user documents). */
export function normalizeStyle(s: Partial<ResumeStyle> | null | undefined): ResumeStyle {
  const d = DEFAULT_RESUME_STYLE;
  if (!s) return d;
  const num = (v: unknown, lo: number, hi: number, dflt: number) => (typeof v === "number" && v >= lo && v <= hi ? v : dflt);
  const order = Array.isArray(s.sectionOrder) ? s.sectionOrder.filter((k): k is SectionKey => ["experience", "project", "education", "skills"].includes(k)) : [];
  const fullOrder = [...new Set([...order, ...d.sectionOrder])] as SectionKey[];
  return {
    fontName: typeof s.fontName === "string" ? s.fontName.slice(0, 60) : "",
    serif: !!s.serif,
    bodySize: num(s.bodySize, 8.5, 13, d.bodySize),
    nameSize: num(s.nameSize, 12, 32, d.nameSize),
    headingSize: num(s.headingSize, 9, 18, d.headingSize),
    headingUpper: s.headingUpper ?? d.headingUpper,
    headingBold: s.headingBold ?? d.headingBold,
    headingRule: s.headingRule ?? d.headingRule,
    nameAlign: s.nameAlign === "center" ? "center" : "left",
    bullet: typeof s.bullet === "string" && s.bullet.length <= 2 && s.bullet.trim() ? s.bullet : d.bullet,
    dateFormat: (["Mon YYYY", "Month YYYY", "MM/YYYY", "YYYY-MM", "YYYY"] as DateFormat[]).includes(s.dateFormat as DateFormat) ? (s.dateFormat as DateFormat) : d.dateFormat,
    contactSep: typeof s.contactSep === "string" && s.contactSep.length <= 5 ? s.contactSep : d.contactSep,
    margin: num(s.margin, 0.3, 1.2, d.margin),
    sectionOrder: fullOrder,
    source: s.source === "uploaded" ? "uploaded" : "default",
  };
}

/** CSS font stack: the user's font first (if installed), then a close standard one. */
export function cssFont(s: ResumeStyle): string {
  const generic = s.serif ? `"Times New Roman", Times, Georgia, serif` : `Calibri, "Segoe UI", Arial, Helvetica, sans-serif`;
  return s.fontName ? `"${s.fontName.replace(/"/g, "")}", ${generic}` : generic;
}

/** Standard PDF font closest to the user's (server PDFs can only use built-in fonts). */
export function pdfFontFamily(s: ResumeStyle): { regular: string; bold: string } {
  return s.serif ? { regular: "Times-Roman", bold: "Times-Bold" } : { regular: "Helvetica", bold: "Helvetica-Bold" };
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2025-06" in the user's format; "present" -> "Present"; anything else as written. */
export function formatResumeDate(s: string, fmt: DateFormat): string {
  const t = (s ?? "").trim();
  if (!t) return "";
  if (/^(present|current|now)$/i.test(t)) return "Present";
  const m = t.match(/^(\d{4})[-/.](\d{1,2})$/);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) {
    const y = m[1];
    const mo = Number(m[2]);
    switch (fmt) {
      case "Month YYYY":
        return `${MONTH[mo - 1]} ${y}`;
      case "MM/YYYY":
        return `${String(mo).padStart(2, "0")}/${y}`;
      case "YYYY-MM":
        return `${y}-${String(mo).padStart(2, "0")}`;
      case "YYYY":
        return y;
      default:
        return `${MON[mo - 1]} ${y}`;
    }
  }
  return t;
}

export function formatRange(start: string, end: string, fmt: DateFormat): string {
  return [formatResumeDate(start, fmt), formatResumeDate(end, fmt)].filter(Boolean).join(" – ");
}

export function styleSummary(s: ResumeStyle): string {
  return [
    s.fontName || (s.serif ? "Serif font" : "Sans-serif font"),
    `${s.bodySize}pt text`,
    s.headingUpper ? "UPPERCASE headings" : "Title-case headings",
    s.headingRule ? "lines under headings" : "no heading lines",
    `"${s.bullet}" bullets`,
    `dates like ${formatResumeDate("2025-06", s.dateFormat)}`,
    s.nameAlign === "center" ? "centered name" : "name on the left",
  ].join(" · ");
}

// ---------------- filling one page ----------------

export interface PlanEntry {
  id: string;
  /** Higher = more relevant to the job. */
  priority: number;
  /** Candidate lines in preferred order (the planner keeps a prefix of these). */
  lines: string[];
  /** Header lines this entry takes (title/org/dates, location). */
  headerLines: number;
}

/**
 * Choose how many lines of each entry to keep so the page is as full as possible without overflowing.
 * Budget is in "text lines" of the body size; a line of text wraps every `charsPerLine` characters.
 * Every entry keeps at least `minLines` (if it has them), then the most relevant entries take more lines
 * first while they fit.
 */
export function planPage(entries: PlanEntry[], budget: number, charsPerLine: number, minLines = 1): Map<string, number> {
  const cost = (l: string) => Math.max(1, Math.ceil(l.length / charsPerLine));
  const keep = new Map(entries.map((e) => [e.id, 0]));
  let used = entries.reduce((t, e) => t + e.headerLines, 0);
  const order = [...entries].sort((a, b) => b.priority - a.priority);
  // Minimum lines for everyone (most relevant first) while space lasts.
  for (const e of order) {
    for (let i = 0; i < Math.min(minLines, e.lines.length); i++) {
      const c = cost(e.lines[i]);
      if (used + c > budget) break;
      used += c;
      keep.set(e.id, i + 1);
    }
  }
  // Then the most relevant entries take more lines first, as long as they fit.
  for (const e of order) {
    for (let k = keep.get(e.id)!; k < e.lines.length; k++) {
      const c = cost(e.lines[k]);
      if (used + c > budget) break;
      used += c;
      keep.set(e.id, k + 1);
    }
  }
  return keep;
}

/** Approximate one-page budget (lines) and wrap width (chars) for a style. */
export function pageMetrics(s: ResumeStyle, opts: { sections: number; contactLines?: number; skillsChars?: number } ) {
  const lineH = s.bodySize * 1.32;
  const usable = (11 - 2 * Math.min(s.margin, 0.75)) * 72;
  const fixed = s.nameSize * 1.25 + lineH * (opts.contactLines ?? 1) + 8 + opts.sections * (s.headingSize * 1.25 + 10);
  const charsPerLine = Math.floor(((8.5 - 2 * s.margin) * 72 - 14) / (s.bodySize * 0.5));
  const skillsLines = opts.skillsChars ? Math.ceil(opts.skillsChars / charsPerLine) : 0;
  const budget = Math.floor((usable - fixed) / lineH) - skillsLines;
  return { budget: Math.max(10, budget), charsPerLine };
}
