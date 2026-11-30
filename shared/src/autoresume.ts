/**
 * Automatic one-page resume for a specific job, built only from the user's own Experience entries.
 * Nothing is reworded or added: entries are chosen and ordered, and each entry's lines are copied word
 * for word, preferring the lines that mention skills the posting asks for. The skills line lists only
 * skills the chosen entries actually show.
 */
import { canonicalSkill, dedupeSkills, evidencedSkills, sourceLines, textHasSkill, type VaultRecord } from "./honesty";
import type { QuickFit } from "./fit";
import { DEFAULT_RESUME_STYLE, formatRange, pageMetrics, planPage, type ResumeStyle } from "./resumestyle";

export interface ResumeContact {
  name: string;
  email: string;
  phone?: string;
  location?: string;
  links?: string[];
}

export interface AutoResumeEntry {
  recordId: string;
  title: string;
  org: string;
  location: string;
  dates: string;
  /** Lines copied word for word from the entry. */
  lines: string[];
  /** Skills from the posting that this entry shows. */
  matched: string[];
}

export interface AutoResume {
  contact: ResumeContact;
  style: ResumeStyle;
  forJob: { title: string; company: string };
  experience: AutoResumeEntry[];
  projects: AutoResumeEntry[];
  education: AutoResumeEntry[];
  skills: string[];
}

/** Most entries considered per section; the page planner then fills exactly one page. */
export const AUTO_LIMITS = { experience: 4, projects: 4, education: 2, skills: 20 };

const monthKey = (s: string) => {
  const t = s.trim().toLowerCase();
  if (!t || /present|current|now/.test(t)) return 999999;
  const m = t.match(/(\d{4})(?:[-/.](\d{1,2}))?/);
  return m ? Number(m[1]) * 12 + (m[2] ? Number(m[2]) : 12) : 0;
};

/** All of an entry's lines, those mentioning the posting's skills first (stable). */
function rankedLines(r: VaultRecord, skills: string[]): { l: string; i: number }[] {
  const score = (l: string) => skills.filter((s) => textHasSkill(l, s)).length;
  return sourceLines(r)
    .map((l, i) => ({ l, i, s: score(l) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(({ l, i }) => ({ l, i }));
}

export function buildAutoResume(
  job: { title: string; company: string },
  fit: QuickFit,
  records: VaultRecord[],
  contact: ResumeContact,
  style: ResumeStyle = DEFAULT_RESUME_STYLE,
  /** Multiplier on the estimated line budget; the PDF step lowers it until the page fits exactly. */
  budgetScale = 1,
): AutoResume {
  const skills = fit.skills;
  const weight = (s: string) => (fit.required.some((r) => canonicalSkill(r) === canonicalSkill(s)) ? 2 : 1);
  const relevance = (r: VaultRecord) => evidencedSkills(r, skills).reduce((t, s) => t + weight(s), 0);

  // Experience: the most relevant roles; if fewer than 2 match, fill with the most recent ones so the
  // resume still shows your work history.
  const jobs = records.filter((r) => r.kind === "experience");
  const byRelevance = [...jobs].sort((a, b) => relevance(b) - relevance(a) || monthKey(b.end) - monthKey(a.end));
  let chosenJobs = byRelevance.filter((r) => relevance(r) > 0).slice(0, AUTO_LIMITS.experience);
  if (chosenJobs.length < 2) {
    const recent = [...jobs].sort((a, b) => monthKey(b.end) - monthKey(a.end));
    for (const r of recent) if (chosenJobs.length < Math.min(2, jobs.length) && !chosenJobs.includes(r)) chosenJobs.push(r);
  }
  chosenJobs = chosenJobs.sort((a, b) => monthKey(b.end) - monthKey(a.end));

  // Projects: only ones that show at least one skill the posting asks for, most relevant first.
  const projects = records
    .filter((r) => r.kind === "project" && relevance(r) > 0)
    .sort((a, b) => relevance(b) - relevance(a))
    .slice(0, AUTO_LIMITS.projects);

  const education = records
    .filter((r) => r.kind === "education")
    .sort((a, b) => monthKey(b.end) - monthKey(a.end))
    .slice(0, AUTO_LIMITS.education);

  // Other entries (less relevant to this role) can fill leftover space, so the page isn't half empty.
  const fillerJobs = jobs.filter((r) => !chosenJobs.includes(r)).sort((a, b) => monthKey(b.end) - monthKey(a.end));
  const fillerProjects = records.filter((r) => r.kind === "project" && !projects.includes(r)).sort((a, b) => monthKey(b.end) - monthKey(a.end));

  const chosen = [...chosenJobs, ...projects, ...education];
  const shown = (list: string[]) => list.filter((s) => chosen.some((r) => evidencedSkills(r, [s]).length));
  const skillLine = dedupeSkills([...shown(fit.required), ...shown(fit.preferred), ...chosen.flatMap((r) => r.stack)]).slice(0, AUTO_LIMITS.skills);

  // Fill exactly one page: most relevant entries get lines first, everyone gets at least two.
  const ranked = new Map(chosen.map((r) => [r.id, rankedLines(r, skills)]));
  const sectionCount = [chosenJobs, projects, education].filter((x) => x.length).length + (skillLine.length ? 1 : 0);
  const { budget, charsPerLine } = pageMetrics(style, { sections: sectionCount, contactLines: 1, skillsChars: skillLine.join(", ").length });
  const keep = planPage(
    chosen.map((r) => ({
      id: r.id,
      priority: relevance(r) * 10 + (r.kind === "experience" ? 5 : r.kind === "project" ? 3 : 0),
      lines: ranked.get(r.id)!.map((x) => x.l),
      headerLines: r.location && r.kind !== "education" ? 1.8 : 1.3,
    })),
    Math.floor(budget * budgetScale),
    charsPerLine,
    2,
  );
  // Fill leftover space with the other entries, in your own words, while they fit (at least 2 lines each).
  const cost = (l: string) => Math.max(1, Math.ceil(l.length / charsPerLine));
  const headerCost = (r: VaultRecord) => (r.location && r.kind !== "education" ? 1.8 : 1.3);
  let used = chosen.reduce((t, r) => t + headerCost(r) + (ranked.get(r.id) ?? []).slice(0, keep.get(r.id) ?? 0).reduce((u, x) => u + cost(x.l), 0), 0);
  const room = Math.floor(budget * budgetScale);
  const extraJobs: VaultRecord[] = [];
  const extraProjects: VaultRecord[] = [];
  for (const r of [...fillerJobs, ...fillerProjects]) {
    const lines = rankedLines(r, skills);
    if (lines.length === 0) continue;
    let n = 0;
    let c = headerCost(r);
    while (n < lines.length && used + c + cost(lines[n].l) <= room) c += cost(lines[n++].l);
    if (n < Math.min(2, lines.length)) continue;
    used += c;
    ranked.set(r.id, lines);
    keep.set(r.id, n);
    (r.kind === "experience" ? extraJobs : extraProjects).push(r);
    if (extraJobs.length + chosenJobs.length >= AUTO_LIMITS.experience + 1 && extraProjects.length + projects.length >= AUTO_LIMITS.projects + 1) break;
  }

  const entry = (r: VaultRecord): AutoResumeEntry => ({
    recordId: r.id,
    title: r.title,
    org: r.org,
    location: r.location,
    dates: formatRange(r.start, r.end, style.dateFormat),
    lines: ranked.get(r.id)!.slice(0, keep.get(r.id) ?? 0).sort((a, b) => a.i - b.i).map((x) => x.l),
    matched: evidencedSkills(r, skills),
  });

  return {
    contact,
    style,
    forJob: job,
    experience: [...chosenJobs, ...extraJobs].sort((a, b) => monthKey(b.end) - monthKey(a.end)).map(entry),
    projects: [...projects, ...extraProjects].map(entry),
    education: education.map(entry),
    skills: skillLine,
  };
}

/** Plain-text version (for tests and as a readable fallback). */
export function autoResumeText(r: AutoResume): string {
  const out: string[] = [r.contact.name, [r.contact.email, r.contact.phone, r.contact.location, ...(r.contact.links ?? [])].filter(Boolean).join(" · "), ""];
  const section = (name: string, items: AutoResumeEntry[]) => {
    if (!items.length) return;
    out.push(name.toUpperCase());
    for (const e of items) {
      out.push([e.title, e.org].filter(Boolean).join(", ") + (e.dates ? `  (${e.dates})` : ""));
      for (const l of e.lines) out.push(`  - ${l}`);
    }
    out.push("");
  };
  section("Experience", r.experience);
  section("Projects", r.projects);
  section("Education", r.education);
  if (r.skills.length) out.push("SKILLS", r.skills.join(", "));
  return out.join("\n").trim();
}
