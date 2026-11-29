/**
 * Structured reading of a job posting, done with rules so it is free, instant and works offline.
 * The server refines it with AI once per posting (shared by every user who follows that company);
 * the shape is the same either way, so matching code doesn't care which produced it.
 */
import { jobSkills } from "./skills";
import { canonicalSkill } from "./honesty";

export type Level = "intern" | "entry" | "mid" | "senior" | "lead";

export interface PostingAnalysis {
  /** Skills the posting requires. */
  required: string[];
  /** Nice-to-have / preferred / bonus skills. */
  preferred: string[];
  /** Smallest "N+ years of experience" the posting states. */
  yearsMin: number | null;
  degree: "bachelor" | "master" | "phd" | null;
  /** Visa sponsorship: explicitly offered, explicitly not offered, or not stated. */
  sponsorship: "yes" | "no" | null;
  workplace: "remote" | "hybrid" | "onsite" | null;
  salary: { min: number; max: number; currency: string; period: "year" | "hour" } | null;
  level: Level | null;
  source: "rules" | "ai";
}

const PREFERRED_HEAD = /\b(preferred|nice[- ]to[- ]haves?|bonus|pluses|a plus|desired|good to have|would be (great|nice)|extra credit|ideally|not required|optional)\b/i;
const REQUIRED_HEAD = /\b(requirements?|require|qualifications?|what you('ll)? (need|bring)|what we (require|expect)|must[- ]haves?|minimum|basic|you (have|bring)|about you|who you are|what we('re)? look(ing)? for|skills|experience)\b/i;
const OTHER_HEAD = /\b(benefits|perks|about (us|the company|palantir|our company)|compensation|salary|pay range|what we offer|why join|equal (employment )?opportunit|our values|how to apply|life at|culture|eeo|diversity)\b/i;
/** "What you'll do" / responsibilities: skills used on the job, counted like requirements. */
const ROLE_HEAD = /\b(responsibilit|what you('ll)? (do|work on|achieve)|the role|day[- ]to[- ]day|your impact|in this role)/i;
const INLINE_PREFERRED = /\b(is a plus|a plus|preferred|nice to have|bonus|ideally|desirable|familiarity with|exposure to)\b/i;

const isHeader = (line: string) => line.length <= 70 && !/[.;]$/.test(line) && /[a-z]/i.test(line) && line.split(/\s+/).length <= 9;

type Section = "required" | "preferred" | "other" | "intro";

/** Split the description into lines tagged with the section they belong to. */
export function sectionLines(description: string): { line: string; section: Section }[] {
  let section: Section = "intro";
  const out: { line: string; section: Section }[] = [];
  // Lines, then sentences, so "…Kafka. Docker is a plus." marks only Docker as preferred.
  for (const raw of description.split(/\n+/).flatMap((l) => l.split(/(?<=[.!?])\s+(?=[A-Z])/))) {
    const line = raw.replace(/^[\s•*\-–·]+/, "").trim();
    if (!line) continue;
    if (isHeader(line) && !jobSkills("", line).length) {
      if (PREFERRED_HEAD.test(line)) section = "preferred";
      else if (OTHER_HEAD.test(line)) section = "other";
      else if (REQUIRED_HEAD.test(line)) section = "required";
      else if (ROLE_HEAD.test(line)) section = "intro";
    }
    out.push({ line, section });
  }
  return out;
}

export function levelFromTitle(title: string): Level | null {
  const t = title.toLowerCase();
  if (/\b(intern|internship|co-?op|apprentice)\b/.test(t)) return "intern";
  if (/\b(new grad|graduate|entry[- ]level|junior|jr\.?|associate|university|early career|campus)\b/.test(t) || /\b(i|1)\s*$/.test(t)) return "entry";
  if (/\b(manager|director|head of|vp|vice president)\b/.test(t)) return "lead";
  if (/\b(senior|sr\.?|staff|principal|lead|distinguished|iii|iv|v)\b/.test(t)) return "senior";
  if (/\b(ii|2|mid[- ]level|intermediate)\b/.test(t)) return "mid";
  return null;
}

export function yearsMin(description: string): number | null {
  const re = /(?:at least|minimum of|min\.?)?\s*(\d{1,2})\s*\+?\s*(?:-|–|to)?\s*(?:\d{1,2})?\s*\+?\s*years?(?:\s+of)?(?:\s+[\w/-]+){0,4}?\s+experience/gi;
  let best: number | null = null;
  for (const m of description.matchAll(re)) {
    const n = Number(m[1]);
    if (n > 0 && n <= 20) best = best === null ? n : Math.min(best, n);
  }
  return best;
}

export function sponsorship(text: string): PostingAnalysis["sponsorship"] {
  if (
    /\b(unable|not able|cannot|can't|won't|will not|do(es)? not|don't|are not able)\s+(to\s+)?(provide\s+|offer\s+|support\s+)?(visa\s+|immigration\s+)?sponsor/i.test(text) ||
    /\bno (visa |immigration )?sponsorship\b/i.test(text) ||
    /\bsponsorship (is |will )?not (be )?(available|provided|offered)\b/i.test(text) ||
    /\bwithout (the need for |requiring )?(current or future )?(visa |employer )?sponsorship\b/i.test(text) ||
    /\bnot (eligible|available) for (visa )?sponsorship\b/i.test(text)
  )
    return "no";
  if (/\b(visa |immigration )?sponsorship (is )?(available|provided|offered)\b/i.test(text) || /\b(will|can|do|does) (provide |offer )?(visa |immigration )?sponsor(ship)?\b/i.test(text))
    return "yes";
  return null;
}

export function workplace(title: string, location: string, description: string): PostingAnalysis["workplace"] {
  const head = `${title} ${location}`;
  if (/\bhybrid\b/i.test(head)) return "hybrid";
  if (/\bremote\b/i.test(head)) return "remote";
  if (/\b(on-?site|in[- ]office)\b/i.test(head)) return "onsite";
  if (/\bhybrid\b/i.test(description)) return "hybrid";
  if (/\b(fully remote|100% remote|remote[- ]first|work from anywhere)\b/i.test(description)) return "remote";
  if (/\b(on-?site|in[- ]office|in person) (role|position|\d days)\b/i.test(description)) return "onsite";
  return null;
}

const money = (s: string) => {
  const k = /k$/i.test(s);
  const n = Number(s.replace(/[k,]/gi, ""));
  return k ? n * 1000 : n;
};

export function salary(text: string): PostingAnalysis["salary"] {
  const cur = (sym: string) => (sym === "£" ? "GBP" : sym === "€" ? "EUR" : "USD");
  const hourly = text.match(/([$£€])\s?(\d{2,3}(?:\.\d{1,2})?)\s*(?:-|–|to)\s*[$£€]?\s?(\d{2,3}(?:\.\d{1,2})?)\s*(?:\/|per|an)\s*(?:hr|hour)/i);
  if (hourly) return { min: Number(hourly[2]), max: Number(hourly[3]), currency: cur(hourly[1]), period: "hour" };
  const yearly = text.match(/([$£€])\s?(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d)?[kK])\s*(?:-|–|to)\s*[$£€]?\s?(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d)?[kK])/);
  if (yearly) {
    const min = money(yearly[2]);
    const max = money(yearly[3]);
    if (min >= 15_000 && max >= min && max < 2_000_000) return { min, max, currency: cur(yearly[1]), period: "year" };
  }
  return null;
}

export function degree(text: string): PostingAnalysis["degree"] {
  const found: PostingAnalysis["degree"][] = [];
  if (/\b(bachelor'?s?|b\.?s\.?c?|b\.?a\.?|b\.?tech|undergraduate degree|4-year degree|four-year degree)\b/i.test(text)) found.push("bachelor");
  if (/\b(master'?s?|m\.?s\.?c?|m\.?eng|graduate degree)\b/i.test(text)) found.push("master");
  if (/\b(ph\.?d|doctorate|doctoral)\b/i.test(text)) found.push("phd");
  return found[0] ?? null;
}

export function analyzePosting(job: { title: string; location?: string; description: string }, extraSkills: string[] = []): PostingAnalysis {
  const lines = sectionLines(job.description);
  const pref = new Set<string>();
  const req = new Set<string>();
  const order: string[] = [];
  const add = (set: Set<string>, skills: string[]) =>
    skills.forEach((s) => {
      const c = canonicalSkill(s);
      if (!order.some((o) => canonicalSkill(o) === c)) order.push(s);
      set.add(c);
    });
  for (const { line, section } of lines) {
    const skills = jobSkills("", line, extraSkills);
    if (!skills.length) continue;
    if (section === "preferred" || INLINE_PREFERRED.test(line)) add(pref, skills);
    else if (section !== "other") add(req, skills);
  }
  // Skills in the title are always required ("React Engineer").
  add(req, jobSkills(job.title, "", extraSkills));
  const required = order.filter((s) => req.has(canonicalSkill(s))).slice(0, 15);
  const preferred = order.filter((s) => pref.has(canonicalSkill(s)) && !req.has(canonicalSkill(s))).slice(0, 10);
  return {
    required,
    preferred,
    yearsMin: yearsMin(job.description),
    degree: degree(job.description),
    sponsorship: sponsorship(job.description),
    workplace: workplace(job.title, job.location ?? "", job.description),
    salary: salary(job.description),
    level: levelFromTitle(job.title),
    source: "rules",
  };
}
