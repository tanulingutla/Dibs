import { DEFAULT_RESUME_STYLE, normalizeStyle, type DateFormat, type NewVaultRecord, type ResumeStyle, type SectionKey } from "@earlybird/shared";

// ---------------- resume PDF -> text + style (runs entirely in the browser) ----------------

interface Run {
  str: string;
  x: number;
  y: number;
  size: number;
  font: string;
  bold: boolean;
  eol: boolean;
}

/**
 * Read a PDF resume locally: its text (for Experience) and its look (font, sizes, headings, bullets,
 * date format, layout) so the resumes Dibs makes can match it. The file never leaves the device.
 */
export async function readResumePdf(file: File): Promise<{ text: string; style: ResumeStyle }> {
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: string[] = [];
  const runs: Run[] = [];
  let pageWidth = 612;
  for (let i = 1; i <= Math.min(pdf.numPages, 6); i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    if (i === 1) {
      pageWidth = page.getViewport({ scale: 1 }).width;
      // Loading the operator list makes the real font names (e.g. "ABCDEF+Calibri-Bold") available.
      await page.getOperatorList().catch(() => undefined);
    }
    let line = "";
    const lines: string[] = [];
    for (const item of content.items) {
      if (!("str" in item)) continue;
      if (i === 1 && item.str.trim()) {
        const [a, b, , , x, y] = item.transform as number[];
        let real = "";
        try {
          real = page.commonObjs.has(item.fontName) ? (page.commonObjs.get(item.fontName)?.name ?? "") : "";
        } catch {
          real = "";
        }
        const family = real || content.styles[item.fontName]?.fontFamily || "";
        runs.push({ str: item.str, x, y, size: Math.round(Math.hypot(a, b) * 2) / 2, font: family, bold: /bold|black|heavy|semibold/i.test(family), eol: item.hasEOL });
      }
      line += item.str;
      if (item.hasEOL) {
        lines.push(line.trim());
        line = "";
      } else line += item.str && !item.str.endsWith(" ") ? " " : "";
    }
    if (line.trim()) lines.push(line.trim());
    pages.push(lines.filter(Boolean).join("\n"));
  }
  const text = pages.join("\n\n").replace(/[ \t]+/g, " ").trim();
  if (text.length < 40) throw new Error("Couldn't read text from this PDF (it may be a scanned image). Paste the text instead.");
  return { text, style: detectStyle(runs, pageWidth, text) };
}

/** Kept for callers that only need the text. */
export async function pdfToText(file: File): Promise<string> {
  return (await readResumePdf(file)).text;
}

const HEADING_RE = /^(work |professional |relevant )?experience$|^employment|^(academic |personal |selected |technical )?projects?$|^education$|^(technical )?skills$|^technologies$|^summary$|^certifications?$|^leadership|^awards/i;

function detectStyle(runs: Run[], pageWidth: number, text: string): ResumeStyle {
  if (!runs.length) return { ...DEFAULT_RESUME_STYLE };
  // Group runs into lines by y.
  const byY = new Map<number, Run[]>();
  for (const r of runs) {
    const key = Math.round(r.y);
    const near = [...byY.keys()].find((k) => Math.abs(k - key) <= 2);
    byY.set(near ?? key, [...(byY.get(near ?? key) ?? []), r]);
  }
  const lines = [...byY.entries()].sort((a, b) => b[0] - a[0]).map(([, rs]) => rs.sort((a, b) => a.x - b.x));
  const lineText = (rs: Run[]) => rs.map((r) => r.str).join("").replace(/\s+/g, " ").trim();

  // Body: the size and font covering the most characters.
  const weight = new Map<string, number>();
  const sizeW = new Map<number, number>();
  for (const r of runs) {
    const fam = cleanFont(r.font);
    if (fam) weight.set(fam, (weight.get(fam) ?? 0) + r.str.length);
    sizeW.set(r.size, (sizeW.get(r.size) ?? 0) + r.str.length);
  }
  const top = (m: Map<string | number, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const bodySize = (top(sizeW as Map<string | number, number>) as number) || DEFAULT_RESUME_STYLE.bodySize;
  const fontName = (top(weight as Map<string | number, number>) as string) || "";

  // Name: the first line, usually the largest text.
  const first = lines[0];
  const nameSize = Math.max(...first.map((r) => r.size));
  const firstMid = (first[0].x + first[first.length - 1].x + 8 * lineText(first).length * 0.25) / 2;
  const nameAlign = Math.abs(first[0].x - (pageWidth - (first[first.length - 1].x - first[0].x)) / 2) < pageWidth * 0.08 || Math.abs(firstMid - pageWidth / 2) < pageWidth * 0.06 ? "center" : "left";

  // Headings and their order.
  const headingLines = lines.filter((l) => HEADING_RE.test(lineText(l).replace(/[:|]+$/, "")));
  const heading = headingLines[0];
  const order: SectionKey[] = [];
  for (const l of headingLines) {
    const t = lineText(l).toLowerCase();
    const k: SectionKey | null = /experience|employment/.test(t) ? "experience" : /project/.test(t) ? "project" : /education/.test(t) ? "education" : /skill|technolog/.test(t) ? "skills" : null;
    if (k && !order.includes(k)) order.push(k);
  }

  // Bullets: the most common first character of indented, non-heading lines.
  const bulletCounts = new Map<string, number>();
  for (const l of lines) {
    const c = lineText(l)[0];
    if (c && /[•●▪◦‣∙·■□➢➤–—*-]/.test(c)) bulletCounts.set(c, (bulletCounts.get(c) ?? 0) + 1);
  }
  const bullet = (top(bulletCounts as Map<string | number, number>) as string) || DEFAULT_RESUME_STYLE.bullet;

  // Dates and contact separator from the text.
  const dateFormat: DateFormat = /\b(January|February|March|April|June|July|August|September|October|November|December)\s+\d{4}/.test(text)
    ? "Month YYYY"
    : /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+\d{4}/.test(text)
      ? "Mon YYYY"
      : /\b\d{1,2}\/\d{4}\b/.test(text)
        ? "MM/YYYY"
        : /\b\d{4}-\d{2}\b/.test(text)
          ? "YYYY-MM"
          : "YYYY";
  const contactLine = lines.slice(1, 4).map(lineText).find((t) => /@|linkedin|github|\d{3}/i.test(t)) ?? "";
  const contactSep = contactLine.includes("|") ? "  |  " : contactLine.includes("•") ? "  •  " : contactLine.includes("·") ? "  ·  " : contactLine.includes("♦") ? "  ♦  " : DEFAULT_RESUME_STYLE.contactSep;

  const margin = Math.min(1.2, Math.max(0.3, Math.min(...runs.map((r) => r.x)) / 72));
  return normalizeStyle({
    fontName,
    serif: /times|serif|garamond|georgia|cambria|book|minion|palatino|cmr|lmroman|computer modern|caslon|baskerville/i.test(fontName) && !/sans/i.test(fontName),
    bodySize,
    nameSize,
    headingSize: heading ? Math.max(...heading.map((r) => r.size)) : DEFAULT_RESUME_STYLE.headingSize,
    headingUpper: heading ? lineText(heading) === lineText(heading).toUpperCase() : true,
    headingBold: heading ? heading.some((r) => r.bold) : true,
    headingRule: true,
    nameAlign,
    bullet,
    dateFormat,
    contactSep,
    margin: Math.round(margin * 20) / 20,
    sectionOrder: order.length ? order : DEFAULT_RESUME_STYLE.sectionOrder,
    source: "uploaded",
  });
}

/** "ABCDEF+Calibri-Bold" -> "Calibri"; "TimesNewRomanPSMT" -> "Times New Roman". */
function cleanFont(name: string): string {
  let n = name.replace(/^[A-Z]{6}\+/, "").replace(/[-,](Bold|Italic|Oblique|Regular|Light|Medium|Semibold|SemiBold|Black|BoldItalic|BoldMT|MT|PSMT|PS).*$/i, "");
  n = n.replace(/(PSMT|MT|PS)$/, "");
  if (/^TimesNewRoman/i.test(n)) return "Times New Roman";
  if (/^Arial/i.test(n)) return "Arial";
  if (/^CMR|^LMRoman/i.test(n)) return "Latin Modern Roman";
  if (/^(sans-serif|serif|monospace)$/i.test(n)) return "";
  return n.replace(/([a-z])([A-Z])/g, "$1 $2").trim();
}

// ---------------- GitHub repos -> Vault projects ----------------

export interface GitHubRepo {
  name: string;
  fullName: string;
  description: string;
  url: string;
  homepage: string;
  language: string | null;
  topics: string[];
  stars: number;
  fork: boolean;
  createdAt: string;
  pushedAt: string;
}

async function gh<T>(path: string, accept = "application/vnd.github+json"): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, { headers: { Accept: accept } });
  if (res.status === 404) throw new Error("GitHub user not found.");
  if (res.status === 403 || res.status === 429) throw new Error("GitHub's hourly limit for anonymous requests was reached. Try again later.");
  if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}.`);
  return (accept.includes("raw") ? res.text() : res.json()) as Promise<T>;
}

/** Public, non-fork repos for a username, most recently pushed first. */
export async function listRepos(username: string): Promise<GitHubRepo[]> {
  const user = username.trim().replace(/^@/, "").replace(/^https?:\/\/github\.com\//i, "").split("/")[0];
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(user)) throw new Error("That doesn't look like a GitHub username.");
  type Raw = {
    name: string;
    full_name: string;
    description: string | null;
    html_url: string;
    homepage: string | null;
    language: string | null;
    topics?: string[];
    stargazers_count: number;
    fork: boolean;
    created_at: string;
    pushed_at: string;
  };
  const raw = await gh<Raw[]>(`/users/${encodeURIComponent(user)}/repos?per_page=100&sort=pushed&type=owner`);
  return raw
    .map((r) => ({
      name: r.name,
      fullName: r.full_name,
      description: r.description ?? "",
      url: r.html_url,
      homepage: r.homepage ?? "",
      language: r.language,
      topics: r.topics ?? [],
      stars: r.stargazers_count,
      fork: r.fork,
      createdAt: r.created_at,
      pushedAt: r.pushed_at,
    }))
    .filter((r) => !r.fork);
}

/** README boilerplate that says nothing about what was built. */
const NOISE =
  /install|npm |pip |yarn |clone|license|contribut|badge|sponsor|donat|patreon|supported by|thanks|thank you|special thanks|star (this|the) repo|follow (me|us)|twitter|discord|you probably want|see how|pull request|issues? page|copyright|getting started|prerequisite|run the following|localhost|questions should|warning:|commonjs|esm|deprecated/i;

/** Plain-text sentences from a README (markdown, badges, code and HTML stripped). */
export function readmeSentences(md: string, max = 4): string[] {
  const lines = md
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .split("\n")
    // headings, tables, quotes, rules, checkboxes, link reference definitions, bare URLs
    .filter((l) => !/^\s*(#|\||>|-{3,}|={3,}|[-*+]\s*\[.?\]|\[[^\]]*\]:|https?:\/\/)/.test(l))
    .map((l) => l.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").replace(/[*_`]/g, "").trim())
    .filter((l) => l.length > 0 && !/https?:\/\//.test(l));
  const out: string[] = [];
  for (const line of lines) {
    // Split only at sentence ends followed by whitespace, so "excalidraw.com" or "v2.1" stay intact.
    for (const raw of line.split(/(?<=[.!?])\s+/)) {
      const s = raw.replace(/^[^\p{L}\p{N}]+/u, "").trim();
      if (s.length >= 30 && s.length <= 300 && /[\p{L}]/u.test(s) && !NOISE.test(s)) out.push(s);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/**
 * Build a Vault project from a repo using only what GitHub says: languages, topics, description and
 * README sentences copied verbatim (no AI rewriting, so nothing can be invented).
 */
export async function repoToRecord(repo: GitHubRepo): Promise<NewVaultRecord> {
  const [languages, readme] = await Promise.all([
    gh<Record<string, number>>(`/repos/${repo.fullName}/languages`).catch(() => ({}) as Record<string, number>),
    gh<string>(`/repos/${repo.fullName}/readme`, "application/vnd.github.raw+json").catch(() => ""),
  ]);
  const langs = Object.entries(languages)
    .sort((a, b) => b[1] - a[1])
    .map(([l]) => l)
    .filter((l) => !/^(HTML|CSS|Shell|Makefile|Dockerfile|Batchfile|PowerShell|Procfile)$/i.test(l) || Object.keys(languages).length <= 2)
    .slice(0, 6);
  const topics = repo.topics.map((t) => t.replace(/-/g, " ")).slice(0, 8);
  const stack = [...new Set([...langs, ...topics])].slice(0, 12);
  const title = repo.name.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    kind: "project",
    title: title.slice(0, 200),
    org: "",
    location: "",
    start: repo.createdAt.slice(0, 7),
    end: repo.pushedAt.slice(0, 7),
    stack,
    responsibilities: readmeSentences(readme),
    outcomes: repo.stars >= 5 ? [`${repo.stars} GitHub stars`] : [],
    links: [repo.url, ...(repo.homepage ? [repo.homepage] : [])].slice(0, 10),
    summary: repo.description.slice(0, 2000),
  };
}
