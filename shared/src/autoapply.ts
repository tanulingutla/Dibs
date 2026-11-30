/**
 * Auto-apply: the user's saved application answers, which job forms Dibs can submit, and how a form
 * field's label maps to a saved answer. Pure logic, shared by the extension (filling) and the server.
 */

export interface EeoAnswers {
  gender: string;
  raceEthnicity: string;
  hispanicLatino: string;
  veteran: string;
  disability: string;
}

/** Saved once in Settings; used to fill every application form. */
export interface ApplyAnswers {
  phone: string;
  linkedin: string;
  github: string;
  website: string;
  city: string;
  state: string;
  country: string;
  /** "Are you legally authorized to work in <country>?" */
  authorizedToWork: boolean;
  /** "Will you now or in the future require sponsorship?" (mirrors the profile setting) */
  needsSponsorship: boolean;
  willingToRelocate: boolean;
  salaryExpectation: string;
  earliestStart: string;
  howDidYouHear: string;
  pronouns: string;
  currentCompany: string;
  /** Most recent school (filled in from Experience education entries). */
  school: string;
  eeo: EeoAnswers;
}

export const EMPTY_APPLY_ANSWERS: ApplyAnswers = {
  phone: "",
  linkedin: "",
  github: "",
  website: "",
  city: "",
  state: "",
  country: "United States",
  authorizedToWork: true,
  needsSponsorship: false,
  willingToRelocate: true,
  salaryExpectation: "",
  earliestStart: "",
  howDidYouHear: "Company careers page",
  pronouns: "",
  currentCompany: "",
  school: "",
  eeo: { gender: "", raceEthnicity: "", hispanicLatino: "", veteran: "", disability: "" },
};

export interface AutoApplySettings {
  enabled: boolean;
  /** Max applications submitted per day. */
  dailyCap: number;
  /** Minimum overall fit % (0 = every match). */
  minFit: number;
  /** When the user turned it on (only jobs found after this are applied to). */
  enabledAt: number | null;
  /** The user ticked the consent box (and when). */
  consentAt: number | null;
}

export const DEFAULT_AUTO_APPLY: AutoApplySettings = { enabled: false, dailyCap: 30, minFit: 0, enabledAt: null, consentAt: null };

export type AutoApplyStatus = "applied" | "needs_you" | "failed" | "skipped";

/** users/{uid}/autoApply/{jobId}: what happened with each job Dibs tried. */
export interface AutoApplyLog {
  jobId: string;
  company: string;
  title: string;
  applyUrl: string;
  status: AutoApplyStatus;
  reason: string;
  at: number;
  /** Questions Dibs answered with AI (label -> answer), for the user's record. */
  aiAnswers?: Record<string, string>;
}

// ---------------- which forms ----------------

export type FormKind = "greenhouse" | "lever" | "ashby";

/**
 * The official application form for a job, if Dibs can fill it. Built from the job's feed and id so it
 * points at the job system's own form (company sites often wrap it in an iframe).
 */
export function applicationForm(job: { feed: string; externalId: string; applyUrl: string }): { kind: FormKind; url: string } | null {
  const [kind, ...rest] = job.feed.split(":");
  const token = rest.join(":");
  if (!token) return null;
  const id = encodeURIComponent(job.externalId);
  if (kind === "greenhouse") return { kind, url: `https://job-boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(token)}&token=${id}` };
  if (kind === "lever") return { kind, url: `https://jobs.lever.co/${encodeURIComponent(token)}/${id}/apply` };
  if (kind === "ashby") return { kind, url: `https://jobs.ashbyhq.com/${encodeURIComponent(token)}/${id}/application` };
  return null;
}

// ---------------- labels -> answers ----------------

export type FieldKey =
  | "firstName" | "lastName" | "fullName" | "email" | "phone" | "linkedin" | "github" | "website"
  | "location" | "city" | "country" | "currentCompany" | "authorized" | "sponsorship" | "relocate" | "salary"
  | "start" | "hear" | "pronouns" | "school" | "gender" | "race" | "hispanic" | "veteran" | "disability" | "resume" | "coverLetter";

const RULES: [RegExp, FieldKey][] = [
  [/\bresume\b|\bcv\b/i, "resume"],
  [/cover letter/i, "coverLetter"],
  [/^first name|\bfirst name\b|given name|preferred first/i, "firstName"],
  [/^last name|\blast name\b|family name|surname/i, "lastName"],
  [/^(full )?name\b|^your name/i, "fullName"],
  [/e-?mail/i, "email"],
  [/phone|mobile/i, "phone"],
  [/linkedin/i, "linkedin"],
  [/github/i, "github"],
  [/website|portfolio|personal (site|url)|other (link|url)/i, "website"],
  [/sponsor/i, "sponsorship"],
  [/authori[sz]ed to work|legally (able|eligible|authori[sz]ed)|work authori[sz]ation|eligible to work/i, "authorized"],
  [/relocat/i, "relocate"],
  [/salary|compensation|pay expectation|desired (pay|salary)/i, "salary"],
  [/start date|earliest start|when can you start|notice period|availability to start/i, "start"],
  [/how did you hear|where did you (hear|find|learn)|source|referr(al|ed) source/i, "hear"],
  [/pronoun/i, "pronouns"],
  [/\b(university|college|school)\b.*(attend|graduat|studied|enrolled)|which (university|college|school)/i, "school"],
  [/current (company|employer)|most recent (company|employer)/i, "currentCompany"],
  [/hispanic|latin[oax]/i, "hispanic"],
  [/\brace\b|ethnicity/i, "race"],
  [/\bgender\b|\bsex\b/i, "gender"],
  [/veteran/i, "veteran"],
  [/disabilit/i, "disability"],
  [/^country\b|country of residence|which country|country (do you|are you)/i, "country"],
  [/\b(city|location)\b|where are you (located|based)|current location/i, "location"],
];

export function fieldKey(label: string): FieldKey | null {
  const l = label.replace(/\s+/g, " ").trim();
  if (!l) return null;
  for (const [re, key] of RULES) if (re.test(l)) return key;
  return null;
}

const yesNo = (b: boolean) => (b ? "Yes" : "No");

/** The saved answer for a field, or null when nothing saved applies (then AI or "Needs you"). */
export function answerFor(key: FieldKey, a: ApplyAnswers, person: { firstName: string; lastName: string; email: string }): string | null {
  const loc = [a.city, a.state, a.country].filter(Boolean).join(", ");
  const v: Record<FieldKey, string | null> = {
    firstName: person.firstName,
    lastName: person.lastName,
    fullName: `${person.firstName} ${person.lastName}`.trim(),
    email: person.email,
    phone: a.phone,
    linkedin: a.linkedin,
    github: a.github,
    website: a.website || a.github || a.linkedin,
    location: loc,
    city: a.city,
    country: a.country,
    currentCompany: a.currentCompany,
    authorized: yesNo(a.authorizedToWork),
    sponsorship: yesNo(a.needsSponsorship),
    relocate: yesNo(a.willingToRelocate),
    salary: a.salaryExpectation,
    start: a.earliestStart,
    hear: a.howDidYouHear,
    pronouns: a.pronouns,
    school: a.school,
    gender: a.eeo.gender,
    race: a.eeo.raceEthnicity,
    hispanic: a.eeo.hispanicLatino,
    veteran: a.eeo.veteran,
    disability: a.eeo.disability,
    resume: null,
    coverLetter: null,
  };
  const out = v[key];
  return out && out.trim() ? out.trim() : null;
}

/**
 * Pick the option that best matches an answer (for selects / radio groups). Exact, then starts-with,
 * then contains, then yes/no equivalence, then "decline" phrasing for declines.
 */
export function pickOption(answer: string, options: string[]): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  const a = norm(answer);
  if (!a || !options.length) return null;
  const opts = options.map((o) => ({ o, n: norm(o) })).filter((x) => x.n);
  const hit =
    opts.find((x) => x.n === a) ??
    opts.find((x) => x.n.startsWith(a) || a.startsWith(x.n)) ??
    opts.find((x) => x.n.includes(a) || a.includes(x.n));
  if (hit) return hit.o;
  // "No, I do not have a disability" vs "No, I don't have a disability": match on the leading yes/no.
  const lead = a.split(" ")[0];
  if ((lead === "yes" || lead === "no") && a.length > 3) {
    const same = opts.filter((x) => x.n === lead || x.n.startsWith(lead + " "));
    if (same.length === 1) return same[0].o;
  }
  if (/^(yes|y|true)$/.test(a)) return opts.find((x) => /^yes\b/.test(x.n))?.o ?? null;
  if (/^(no|n|false)$/.test(a)) return opts.find((x) => /^no\b/.test(x.n))?.o ?? null;
  if (/decline|prefer not|don t wish|do not wish/.test(a)) return opts.find((x) => /decline|prefer not|don t wish|do not wish|not to (say|disclose|answer)/.test(x.n))?.o ?? null;
  return null;
}

/** Start of the user's local day isn't known on the server; use UTC days for the daily cap. */
export function startOfUtcDay(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

// ---------------- planning a form ----------------

export interface FormField {
  id: string;
  label: string;
  kind: "text" | "email" | "tel" | "url" | "textarea" | "select" | "combobox" | "radio" | "checkbox" | "file";
  options: string[];
  required: boolean;
}

export interface FieldPlan {
  id: string;
  value?: string;
  values?: string[];
  /** Attach the tailored resume here. */
  resume?: boolean;
}

const EEO_KEYS: FieldKey[] = ["gender", "race", "hispanic", "veteran", "disability"];
const ACCEPT = /^(yes|i (agree|acknowledge|accept|understand|consent|certify|confirm)|agree|acknowledged?|accept(ed)?|i have read|i will read)/i;

/** EEO questions whose label is missing or wrong, recognised by their options. */
export function eeoByOptions(options: string[]): FieldKey | null {
  const all = options.join(" | ").toLowerCase();
  if (/black|african american/.test(all) && /asian/.test(all) && /white/.test(all)) return "race";
  if (/protected veteran|not a veteran|veteran status/.test(all)) return "veteran";
  if (/have a disability|don.t have a disability|do not have a disability/.test(all)) return "disability";
  if (/\bmale\b/.test(all) && /\bfemale\b/.test(all) && options.length <= 6) return "gender";
  return null;
}
const AGREEMENT = /\b(agree(ment)?|acknowledge(ment)?|arbitration|consent|certify|confirm|privacy|terms|accept|attest|understand)\b/i;

/**
 * Decide what goes in each field from the saved answers. Returns the plan plus the questions that
 * still need an answer (sent to AI; whatever it can't answer truthfully makes the job "Needs you").
 */
export function planForm(
  fields: FormField[],
  answers: ApplyAnswers,
  person: { firstName: string; lastName: string; email: string },
): { plan: FieldPlan[]; unknown: FormField[] } {
  const plan: FieldPlan[] = [];
  const unknown: FormField[] = [];
  for (const f of fields) {
    if (f.kind === "file") {
      const key = fieldKey(f.label);
      if (key === "resume" || (!key && /attach|upload/i.test(f.label) && !/cover/i.test(f.label))) plan.push({ id: f.id, resume: true });
      else if (f.required) unknown.push(f);
      continue;
    }
    // A required single checkbox that is an agreement/acknowledgement: accept it.
    if (f.kind === "checkbox" && f.options.length === 1 && AGREEMENT.test(f.label)) {
      plan.push({ id: f.id, values: f.options });
      continue;
    }
    // Agreement dropdowns/radios ("Agreement to Arbitrate": "I agree"): pick the accepting option.
    if (f.options.length && f.options.length <= 3 && AGREEMENT.test(f.label) && !f.options.some((o) => /^no\b/i.test(o.trim()))) {
      const accept = f.options.find((o) => ACCEPT.test(o.trim()));
      if (accept) {
        plan.push(f.kind === "checkbox" ? { id: f.id, values: [accept] } : { id: f.id, value: accept });
        continue;
      }
    }
    const key = fieldKey(f.label) ?? eeoByOptions(f.options);
    let value = key ? answerFor(key, answers, person) : null;
    if (key && EEO_KEYS.includes(key) && !value) value = "Decline to self-identify";
    if (value && f.options.length) {
      const picked = pickOption(value, f.options) ?? (key && EEO_KEYS.includes(key) ? pickOption("Decline to self-identify", f.options) : null);
      if (picked) {
        plan.push(f.kind === "checkbox" ? { id: f.id, values: [picked] } : { id: f.id, value: picked });
        continue;
      }
      value = null;
    }
    if (value) {
      plan.push({ id: f.id, value });
      continue;
    }
    if (f.required || f.kind === "textarea") unknown.push(f);
  }
  return { plan, unknown };
}
