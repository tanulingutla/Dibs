/**
 * Automatic one-page resume for a specific job, built only from the user's own Experience entries.
 * Nothing is reworded or added: entries are chosen and ordered, and each entry's lines are copied word
 * for word, preferring the lines that mention skills the posting asks for. The skills line lists only
 * skills the chosen entries actually show.
 */
import { canonicalSkill, dedupeSkills, evidencedSkills, sourceLines, textHasSkill, type VaultRecord } from "./honesty";
import type { QuickFit } from "./fit";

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
  forJob: { title: string; company: string };
  experience: AutoResumeEntry[];
  projects: AutoResumeEntry[];
  education: AutoResumeEntry[];
  skills: string[];
}

export const AUTO_LIMITS = { experience: 3, projects: 3, education: 2, linesExperience: 4, linesProject: 3, skills: 16 };

const monthKey = (s: string) => {
  const t = s.trim().toLowerCase();
  if (!t || /present|current|now/.test(t)) return 999999;
  const m = t.match(/(\d{4})(?:[-/.](\d{1,2}))?/);
  return m ? Number(m[1]) * 12 + (m[2] ? Number(m[2]) : 12) : 0;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2025-06" -> "Jun 2025"; "2025" and "present" stay as written. */
const pretty = (s: string) => {
  const m = s.trim().match(/^(d{4})[-/.](d{1,2})$/);
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : s.trim().replace(/^present$/i, "Present");
};
const dates = (r: VaultRecord) => [r.start, r.end].filter(Boolean).map(pretty).join(" – ");

/** Lines that mention the posting's skills first (stable), capped. */
function pickLines(r: VaultRecord, skills: string[], max: number): string[] {
  const lines = sourceLines(r);
  const score = (l: string) => skills.filter((s) => textHasSkill(l, s)).length;
  return lines
    .map((l, i) => ({ l, i, s: score(l) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.l);
}

function entry(r: VaultRecord, skills: string[], maxLines: number): AutoResumeEntry {
  return { recordId: r.id, title: r.title, org: r.org, location: r.location, dates: dates(r), lines: pickLines(r, skills, maxLines), matched: evidencedSkills(r, skills) };
}

export function buildAutoResume(job: { title: string; company: string }, fit: QuickFit, records: VaultRecord[], contact: ResumeContact): AutoResume {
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

  const chosen = [...chosenJobs, ...projects, ...education];
  const shown = (list: string[]) => list.filter((s) => chosen.some((r) => evidencedSkills(r, [s]).length));
  const skillLine = dedupeSkills([...shown(fit.required), ...shown(fit.preferred), ...chosen.flatMap((r) => r.stack)]).slice(0, AUTO_LIMITS.skills);

  return {
    contact,
    forJob: job,
    experience: chosenJobs.map((r) => entry(r, skills, AUTO_LIMITS.linesExperience)),
    projects: projects.map((r) => entry(r, skills, AUTO_LIMITS.linesProject)),
    education: education.map((r) => entry(r, skills, 2)),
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
