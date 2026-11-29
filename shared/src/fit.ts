/**
 * Quick, deterministic job fit used in alert emails and on radar cards (no AI call, so it runs in the
 * poller for free and can't hallucinate): which technologies the posting mentions, which of the user's
 * own Vault records prove them, and what's missing.
 */
import { containsTerm } from "./ats/match";
import { canonicalSkill, dedupeSkills, evidencedSkills, skillForms, TECH_LEXICON, type VaultRecord } from "./honesty";

/** Lexicon terms that are too ambiguous in plain English to count as a requirement on their own. */
const AMBIGUOUS = new Set(["c", "r", "go", "express", "unity", "rails", "swift", "excel", "spring", "spark", "git", "ios"]);
const JD_LEXICON = TECH_LEXICON.filter((t) => !AMBIGUOUS.has(t));
/** Alias spellings that are ordinary words in a job posting ("Go to market", "the rest of", "next steps"). */
const AMBIGUOUS_FORMS = new Set([...AMBIGUOUS, "next", "rest", "node", "ts", "tf", "ci", "ai", "ml"]);
const mentions = (text: string, skill: string) => skillForms(skill).some((f) => f && !AMBIGUOUS_FORMS.has(f) && containsTerm(text, f));

export interface UserProfile {
  /** Roles the user is aiming for (also used as radar title keywords). */
  targetRoles: string[];
  locations: string[];
  seniority: "intern" | "entry" | "mid" | "senior" | "";
  /** Skills the user says they have. Shown as "unproven" until a Vault record evidences them. */
  skills: string[];
}

export const EMPTY_PROFILE: UserProfile = { targetRoles: [], locations: [], seniority: "", skills: [] };

/** Title words to exclude for each seniority target (applied to radar filters). */
export const SENIORITY_EXCLUDES: Record<UserProfile["seniority"], string[]> = {
  intern: ["senior", "staff", "principal", "manager", "director", "lead", "head"],
  entry: ["senior", "staff", "principal", "manager", "director", "lead", "head", "intern"],
  mid: ["staff", "principal", "director", "head", "intern"],
  senior: ["intern", "junior", "new grad"],
  "": [],
};

/** Technologies a posting asks for, most-mentioned first (max 15). */
export function jobSkills(title: string, description: string, extra: string[] = []): string[] {
  const text = `${title}\n${description}`;
  const lower = text.toLowerCase();
  const found = [...JD_LEXICON, ...extra]
    .filter((s) => s.trim() && mentions(text, s))
    .map((s) => ({ s, n: countForms(lower, s) }))
    .sort((a, b) => b.n - a.n)
    .map((x) => x.s);
  return dedupeSkills(found).slice(0, 15);
}

function countForms(lower: string, skill: string): number {
  const k = skill.toLowerCase();
  let n = 0;
  for (let i = lower.indexOf(k); i !== -1; i = lower.indexOf(k, i + k.length)) n++;
  return Math.max(1, n);
}

export interface FitRecord {
  id: string;
  title: string;
  kind: VaultRecord["kind"];
  matched: string[];
}

export interface QuickFit {
  /** Technologies the posting mentions. */
  skills: string[];
  /** Covered by at least one Vault record. */
  covered: string[];
  /** Not on the user's skills list and not in any record: real gaps. */
  missing: string[];
  /** On the user's skills list but no project/experience shows it yet. */
  unproven: string[];
  /** Best records to put on the resume for this job (max 3). */
  topRecords: FitRecord[];
  /** 0-100: share of the posting's technologies the Vault evidences. Null if the posting names none. */
  matchPct: number | null;
}

export function quickFit(job: { title: string; description: string }, records: VaultRecord[], declaredSkills: string[] = []): QuickFit {
  const skills = jobSkills(job.title, job.description);
  const usable = records.filter((r) => r.kind !== "education");
  const scored = usable
    .map((r) => ({ r, matched: evidencedSkills(r, skills) }))
    .filter((x) => x.matched.length > 0)
    .sort((a, b) => b.matched.length - a.matched.length || (a.r.kind === "experience" ? -1 : 1));
  const coveredSet = new Set(scored.flatMap((x) => x.matched.map(canonicalSkill)));
  // Education records can evidence skills too (coursework), but aren't suggested as resume picks.
  for (const r of records) if (r.kind === "education") evidencedSkills(r, skills).forEach((s) => coveredSet.add(canonicalSkill(s)));
  const declared = new Set(declaredSkills.map(canonicalSkill));
  const covered = skills.filter((s) => coveredSet.has(canonicalSkill(s)));
  const uncovered = skills.filter((s) => !coveredSet.has(canonicalSkill(s)));
  return {
    skills,
    covered,
    missing: uncovered.filter((s) => !declared.has(canonicalSkill(s))),
    unproven: uncovered.filter((s) => declared.has(canonicalSkill(s))),
    topRecords: scored.slice(0, 3).map(({ r, matched }) => ({ id: r.id, title: r.title, kind: r.kind, matched })),
    matchPct: skills.length ? Math.round((100 * covered.length) / skills.length) : null,
  };
}
