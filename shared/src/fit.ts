/**
 * Job fit used in alert emails and on radar cards. Deterministic (no AI call), so it runs in the poller
 * for free and can't hallucinate. It reads the posting's structured analysis (required vs preferred
 * skills, years, level, sponsorship), checks each requirement against the user's own Vault records
 * (with half credit for related skills), and explains the score.
 */
import { canonicalSkill, evidencedSkills, type VaultRecord } from "./honesty";
import { analyzePosting, type Level, type PostingAnalysis } from "./posting";
import { evidenceFor, type Evidence } from "./skills";

export { jobSkills } from "./skills";

export interface UserProfile {
  /** Roles the user is aiming for (also used as radar title keywords, expanded with synonyms). */
  targetRoles: string[];
  locations: string[];
  seniority: "intern" | "entry" | "mid" | "senior" | "";
  /** Skills the user says they have. Shown as "needs proof" until a Vault record evidences them. */
  skills: string[];
  /** Only email postings whose overall fit is at least this % (0 = every role match). */
  minMatch: number;
  /** The user needs visa sponsorship: postings that say they don't sponsor are flagged and not emailed. */
  needsSponsorship: boolean;
  /** Title words the user never wants to see (learned from "Not interested" feedback or typed in). */
  excludeTitles: string[];
}

export const EMPTY_PROFILE: UserProfile = {
  targetRoles: [],
  locations: [],
  seniority: "",
  skills: [],
  minMatch: 0,
  needsSponsorship: false,
  excludeTitles: [],
};

/** Title words to exclude for each seniority target (applied to radar filters). */
export const SENIORITY_EXCLUDES: Record<UserProfile["seniority"], string[]> = {
  intern: ["senior", "staff", "principal", "manager", "director", "lead", "head"],
  entry: ["senior", "staff", "principal", "manager", "director", "lead", "head", "intern"],
  mid: ["staff", "principal", "director", "head", "intern"],
  senior: ["intern", "junior", "new grad"],
  "": [],
};

export interface FitUser {
  skills: string[];
  seniority?: UserProfile["seniority"];
  needsSponsorship?: boolean;
}

export interface FitRecord {
  id: string;
  title: string;
  kind: VaultRecord["kind"];
  matched: string[];
}

export interface FitCheck {
  label: "Skills" | "Similar work" | "Experience" | "Level" | "Sponsorship" | "Work setup" | "Salary";
  status: "good" | "warn" | "bad" | "info";
  detail: string;
}

export interface QuickFit {
  /** All skills the posting names (required first). */
  skills: string[];
  required: string[];
  preferred: string[];
  /** Covered directly by at least one Vault record. */
  covered: string[];
  /** Not shown directly; a related skill is (half credit). */
  related: { skill: string; via: string; proof: string[] }[];
  /** Not on the user's skills list and not in any record: real gaps (required first). */
  missing: string[];
  /** On the user's skills list but no project/experience shows it yet. */
  unproven: string[];
  /** Best records to put on the resume for this job (max 3). */
  topRecords: FitRecord[];
  /** 0-100 skill match: required skills count double, related skills half. Null if the posting names none. */
  matchPct: number | null;
  /** 0-100 overall: skills plus experience and level fit. 0 when blocked. */
  overallPct: number | null;
  /** A hard stop for this user (e.g. needs sponsorship, posting says none). */
  blocked: string | null;
  /** Strong areas: each covered skill with the records that prove it. */
  strengths: { skill: string; proof: string[] }[];
  checks: FitCheck[];
  analysis: PostingAnalysis;
  /** Years of experience in the user's Vault (experience records, overlaps merged). */
  yearsYouHave: number;
  /** Minimum years of experience the posting asks for, if it states one. */
  yearsRequired: number | null;
}

/** Kept for callers that only need the years. */
export { yearsMin as yearsRequired } from "./posting";

// ---------------- experience from the Vault ----------------

function monthIndex(s: string, isEnd: boolean, now: number): number | null {
  const t = s.trim().toLowerCase();
  if (!t) return null;
  if (/present|current|now/.test(t)) {
    const d = new Date(now);
    return d.getUTCFullYear() * 12 + d.getUTCMonth();
  }
  const m = t.match(/(\d{4})(?:[-/.](\d{1,2}))?/);
  if (!m) return null;
  const month = m[2] ? Number(m[2]) - 1 : isEnd ? 11 : 0;
  return Number(m[1]) * 12 + Math.min(11, Math.max(0, month));
}

/** Total years across experience records, merging overlapping periods. */
export function experienceYears(records: VaultRecord[], now = Date.now()): number {
  const spans = records
    .filter((r) => r.kind === "experience")
    .map((r) => [monthIndex(r.start, false, now), monthIndex(r.end || "present", true, now)] as const)
    .filter((s): s is readonly [number, number] => s[0] !== null && s[1] !== null && s[1] >= s[0])
    .map(([a, b]) => [a, b + 1] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  let months = 0;
  let cur: [number, number] | null = null;
  for (const s of spans) {
    if (cur && s[0] <= cur[1]) cur[1] = Math.max(cur[1], s[1]);
    else {
      if (cur) months += cur[1] - cur[0];
      cur = [...s];
    }
  }
  if (cur) months += cur[1] - cur[0];
  return Math.round((months / 12) * 10) / 10;
}

// ---------------- checks ----------------

const LEVEL_FIT: Record<Exclude<UserProfile["seniority"], "">, Partial<Record<Level, FitCheck["status"]>>> = {
  intern: { intern: "good", entry: "warn", mid: "bad", senior: "bad", lead: "bad" },
  entry: { intern: "warn", entry: "good", mid: "warn", senior: "bad", lead: "bad" },
  mid: { intern: "bad", entry: "good", mid: "good", senior: "warn", lead: "bad" },
  senior: { intern: "bad", entry: "warn", mid: "good", senior: "good", lead: "warn" },
};
const LEVEL_LABEL: Record<Level, string> = { intern: "an internship", entry: "entry-level", mid: "mid-level", senior: "senior-level", lead: "a manager/lead role" };
const SCORE: Record<FitCheck["status"], number> = { good: 1, warn: 0.5, bad: 0, info: 1 };

function fmtYears(n: number) {
  return n < 1 ? "under 1 year" : `~${Math.round(n)} year${Math.round(n) === 1 ? "" : "s"}`;
}

export interface FitOptions {
  /** Meaning-based similarity (0-1) between the posting and each Vault record, from embeddings on the server. */
  semantic?: Record<string, number>;
}

/** Similarity above which a record counts as relevant even without shared keywords. */
export const SIMILAR = 0.62;

export function quickFit(
  job: { title: string; description: string; location?: string; analysis?: PostingAnalysis | null },
  records: VaultRecord[],
  userOrSkills: FitUser | string[] = [],
  opts: FitOptions = {},
): QuickFit {
  const user: FitUser = Array.isArray(userOrSkills) ? { skills: userOrSkills } : userOrSkills;
  // Structured posting: AI analysis from the server when present, else rules. The user's own skills are
  // searched for too, so niche tools (Figma, SAP, Tableau…) aren't missed.
  const analysis = job.analysis?.source === "ai" ? withUserSkills(job, job.analysis, user.skills) : analyzePosting(job, user.skills);
  const required = analysis.required.map(tidy);
  const preferred = analysis.preferred.map(tidy).filter((p) => !required.some((r) => canonicalSkill(r) === canonicalSkill(p)));
  const skills = [...required, ...preferred];

  const ev = new Map<string, Evidence>(skills.map((s) => [s, evidenceFor(s, records)]));
  const covered = skills.filter((s) => ev.get(s)!.kind === "direct");
  const related = skills
    .map((s) => ev.get(s)!)
    .filter((e) => e.kind === "related")
    .map((e) => ({ skill: e.skill, via: e.via!, proof: e.proof }));
  const declared = new Set(user.skills.map(canonicalSkill));
  const notDirect = skills.filter((s) => ev.get(s)!.kind !== "direct");
  const missing = notDirect.filter((s) => ev.get(s)!.kind === "none" && !declared.has(canonicalSkill(s)));
  // A skill shown as "close" (related) isn't repeated under "needs proof".
  const unproven = notDirect.filter((s) => declared.has(canonicalSkill(s)) && ev.get(s)!.kind === "none");

  const credit = (s: string) => ({ direct: 1, related: 0.5, none: 0 })[ev.get(s)!.kind];
  const denom = 2 * required.length + preferred.length;
  const matchPct = denom ? Math.round((100 * (2 * required.reduce((a, s) => a + credit(s), 0) + preferred.reduce((a, s) => a + credit(s), 0))) / denom) : null;

  const usable = records.filter((r) => r.kind !== "education");
  const weight = (s: string) => (required.includes(s) ? 2 : 1);
  const sim = (r: VaultRecord) => opts.semantic?.[r.id] ?? 0;
  // Keyword evidence first; meaning-based similarity breaks ties and surfaces related work with no shared keywords.
  const rank = (x: { r: VaultRecord; matched: string[] }) => x.matched.reduce((t, s) => t + weight(s), 0) + 4 * Math.max(0, sim(x.r) - 0.5);
  const top = usable
    .map((r) => ({ r, matched: evidencedSkills(r, skills) }))
    .filter((x) => x.matched.length > 0 || sim(x.r) >= SIMILAR)
    .sort((a, b) => rank(b) - rank(a) || (a.r.kind === "experience" ? -1 : 1));

  // ---- checks ----
  const checks: FitCheck[] = [];
  if (matchPct !== null)
    checks.push({
      label: "Skills",
      status: matchPct >= 60 ? "good" : matchPct >= 30 ? "warn" : "bad",
      detail: `${covered.length} of ${skills.length} shown in your experience${related.length ? `, ${related.length} related` : ""}`,
    });
  if (opts.semantic && usable.length) {
    const best = usable.reduce((a, r) => (sim(r) > sim(a) ? r : a), usable[0]);
    const s = sim(best);
    checks.push({
      label: "Similar work",
      status: s >= 0.72 ? "good" : s >= SIMILAR ? "warn" : "info",
      detail: s >= SIMILAR ? `"${best.title}" is close to what this role does` : "none of your records is very close to this role",
    });
  }
  const yearsYouHave = experienceYears(records);
  if (analysis.yearsMin !== null) {
    const need = analysis.yearsMin;
    checks.push({
      label: "Experience",
      status: yearsYouHave >= need ? "good" : yearsYouHave >= need - 1 ? "warn" : "bad",
      detail: `asks for ${need}+ years; your Vault shows ${fmtYears(yearsYouHave)}`,
    });
  }
  if (analysis.level && user.seniority) {
    const status = LEVEL_FIT[user.seniority][analysis.level] ?? "info";
    checks.push({ label: "Level", status, detail: `${LEVEL_LABEL[analysis.level]} role` });
  }
  let blocked: string | null = null;
  if (user.needsSponsorship) {
    if (analysis.sponsorship === "no") {
      blocked = "Says it does not sponsor visas";
      checks.push({ label: "Sponsorship", status: "bad", detail: "says it does not sponsor visas" });
    } else checks.push({ label: "Sponsorship", status: analysis.sponsorship === "yes" ? "good" : "info", detail: analysis.sponsorship === "yes" ? "offers visa sponsorship" : "not stated" });
  }
  if (analysis.workplace) checks.push({ label: "Work setup", status: "info", detail: analysis.workplace === "onsite" ? "on-site" : analysis.workplace });
  if (analysis.salary) {
    const s = analysis.salary;
    const f = (n: number) => (s.period === "hour" ? `${n}` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);
    const sym = s.currency === "GBP" ? "£" : s.currency === "EUR" ? "€" : "$";
    checks.push({ label: "Salary", status: "info", detail: `${sym}${f(s.min)}–${sym}${f(s.max)}${s.period === "hour" ? "/hr" : ""}` });
  }

  const fitChecks = checks.filter((c) => c.label === "Experience" || c.label === "Level");
  const fitScore = fitChecks.length ? fitChecks.reduce((a, c) => a + SCORE[c.status], 0) / fitChecks.length : 1;
  // Similar work nudges the score up a little (it's evidence, but fuzzier than a named skill).
  const simBonus = opts.semantic ? Math.max(0, Math.max(0, ...usable.map(sim)) - SIMILAR) * 25 : 0;
  const overallPct = blocked ? 0 : matchPct === null && !fitChecks.length ? null : Math.min(100, Math.round(0.7 * (matchPct ?? 60) + 30 * fitScore + simBonus));

  return {
    skills,
    required,
    preferred,
    covered,
    related,
    missing,
    unproven,
    topRecords: top.slice(0, 3).map(({ r, matched }) => ({ id: r.id, title: r.title, kind: r.kind, matched })),
    matchPct,
    overallPct,
    blocked,
    strengths: covered.map((s) => ({ skill: s, proof: ev.get(s)!.proof })),
    checks,
    analysis,
    yearsYouHave,
    yearsRequired: analysis.yearsMin,
  };
}

/** "backend" -> "Backend", "data structures" -> "Data structures"; leaves "PostgreSQL", "gRPC" alone. */
function tidy(s: string): string {
  return /^[a-z]/.test(s) && s === s.toLowerCase() && !/^(c\+\+|c#|ios|grpc|dbt|npm)$/.test(s) ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** AI analysis is shared across users; add the user's own skills that the posting mentions. */
function withUserSkills(job: { title: string; description: string; location?: string }, a: PostingAnalysis, userSkills: string[]): PostingAnalysis {
  if (!userSkills.length) return a;
  const known = new Set([...a.required, ...a.preferred].map(canonicalSkill));
  const rules = analyzePosting(job, userSkills);
  const extraReq = rules.required.filter((s) => !known.has(canonicalSkill(s)) && userSkills.some((u) => canonicalSkill(u) === canonicalSkill(s)));
  const extraPref = rules.preferred.filter((s) => !known.has(canonicalSkill(s)) && userSkills.some((u) => canonicalSkill(u) === canonicalSkill(s)));
  return { ...a, required: [...a.required, ...extraReq], preferred: [...a.preferred, ...extraPref] };
}

/** Should this job be emailed, given the user's minimum setting? Blocked jobs never are; postings with no signal always pass. */
export function passesMinMatch(fit: QuickFit | undefined, minMatch: number): boolean {
  if (fit?.blocked) return false;
  return !minMatch || !fit || fit.overallPct === null || fit.overallPct >= minMatch;
}
