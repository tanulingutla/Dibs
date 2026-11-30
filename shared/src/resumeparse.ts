/**
 * Read resume text into Experience entries without AI (used when AI is unavailable). Everything is
 * copied from the text: section headings decide the kind, a non-bullet line starts an entry, bullet
 * lines become its lines word for word, dates are read from the entry's header, and skills are only
 * the known technologies the entry itself names.
 */
import type { NewVaultRecord, RecordKind } from "./honesty";
import { jobSkills } from "./skills";

const HEADINGS: [RegExp, RecordKind | "skip"][] = [
  [/^(work |professional |relevant )?experience|^employment|^work history|^internships?$/i, "experience"],
  [/^(academic |personal |selected |technical )?projects?$/i, "project"],
  [/^education|^academics?$/i, "education"],
  [/^(technical )?skills|^technologies|^tools|^summary|^objective|^profile|^about|^certifications?|^awards|^honors|^activities|^leadership|^publications|^interests|^languages|^coursework|^relevant coursework|^volunteer/i, "skip"],
];

const BULLET = /^\s*(?:[•●◦▪▫■□‣⁃∙·*–—-]|\d+[.)])\s+/;
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const DATE = `(?:${MONTH}\\s+\\d{4}|\\d{1,2}/\\d{4}|\\d{4}-\\d{2}|\\d{4})`;
const RANGE = new RegExp(`(${DATE})\\s*(?:-|–|—|to)\\s*(${DATE}|present|current|now)`, "i");
const SINGLE = new RegExp(`(?:expected\\s+|graduat\\w*\\s+)?(${DATE})\\s*$`, "i");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Jun 2025" -> "2025-06", "06/2025" -> "2025-06", "2025" stays, "Present" -> "present". */
function normDate(s: string): string {
  const t = s.trim().toLowerCase();
  if (/present|current|now/.test(t)) return "present";
  let m = t.match(new RegExp(`^(${MONTH})\\s+(\\d{4})$`));
  if (m) return `${m[2]}-${String(MONTHS.indexOf(m[1].slice(0, 3)) + 1).padStart(2, "0")}`;
  m = t.match(/^(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[2]}-${m[1].padStart(2, "0")}`;
  return t.slice(0, 10);
}

function headingKind(line: string): RecordKind | "skip" | null {
  const t = line.replace(/[:|]+$/, "").trim();
  if (t.length > 40 || BULLET.test(line)) return null;
  for (const [re, kind] of HEADINGS) if (re.test(t)) return kind;
  return null;
}

interface Draft {
  kind: RecordKind;
  header: string[];
  lines: string[];
}

function toRecord(d: Draft): NewVaultRecord | null {
  let headerText = d.header.join(" | ");
  let start = "";
  let end = "";
  const range = headerText.match(RANGE);
  if (range) {
    start = normDate(range[1]);
    end = normDate(range[2]);
    headerText = headerText.replace(range[0], " ");
  } else {
    const single = headerText.match(SINGLE);
    if (single) {
      end = normDate(single[1]);
      headerText = headerText.replace(single[0], " ");
    }
  }
  // Header pieces: "Title, Org", "Org | Title", "Org — Title", over one or two lines.
  const parts = headerText
    .split(/\s*(?:\||,|\s[–—-]\s|\t| {3,})\s*/)
    .map((p) => p.trim());
  const clean = parts.filter((p) => p.length > 1);
  const location = clean.find((p) => /\b([A-Z]{2}|Remote|USA|United States|India|UK|Canada)\b$/.test(p) && p.length < 40) ?? "";
  const rest = clean.filter((p) => p !== location);
  const title = (rest[0] ?? "").slice(0, 200);
  if (!title) return null;
  const org = (rest[1] ?? "").slice(0, 200);
  const lines = d.lines.map((l) => l.replace(BULLET, "").trim()).filter((l) => l.length > 2);
  const text = [d.header.join(" "), ...lines].join("\n");
  return {
    kind: d.kind,
    title,
    org: d.kind === "project" ? "" : org,
    location: location.slice(0, 120),
    start,
    end,
    stack: jobSkills("", text).slice(0, 20),
    responsibilities: lines.slice(0, 30),
    outcomes: [],
    links: [],
    summary: "",
  };
}

export function parseResumeText(text: string): NewVaultRecord[] {
  const rows = text.replace(/\r/g, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  const out: NewVaultRecord[] = [];
  let kind: RecordKind | "skip" | null = null;
  let cur: Draft | null = null;
  const flush = () => {
    if (cur) {
      const r = toRecord(cur);
      if (r) out.push(r);
    }
    cur = null;
  };
  for (const raw of rows) {
    const line = raw.trim();
    if (!line) continue;
    const h = headingKind(line);
    if (h) {
      flush();
      kind = h;
      continue;
    }
    if (!kind || kind === "skip") continue;
    if (BULLET.test(raw)) {
      if (cur) cur.lines.push(line);
      continue;
    }
    // A non-bullet line is one of: the second header line ("Org, City" under "Title  Dates"); a
    // description sentence (long, or the header is already complete); or the start of the next entry
    // (a short line after this entry's lines, or a line with dates when this header already has dates).
    const hasDates = RANGE.test(line) || SINGLE.test(line);
    const headerHasDates = !!cur && cur.header.some((h) => RANGE.test(h) || SINGLE.test(h));
    const startsEntry = !cur || (cur.lines.length > 0 && (line.length <= 80 || hasDates)) || (hasDates && headerHasDates);
    if (startsEntry) {
      flush();
      cur = { kind, header: [line], lines: [] };
    } else if (cur && cur.header.length < 2 && !cur.lines.length && line.length <= 80) cur.header.push(line);
    else if (cur) cur.lines.push(line);
  }
  flush();
  return out.slice(0, 30);
}
