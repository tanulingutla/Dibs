/**
 * Email -> application status, entirely on the user's device.
 * The rule classifier is the always-available fallback; the app prefers Gemini Nano (ONLY_ON_DEVICE)
 * and never sends email content anywhere.
 */
import { containsTerm } from "./ats/match";
import type { Application, Status } from "./applications";

export type EmailLabel = "applied" | "rejection" | "interview" | "assessment" | "offer" | "other";

export const LABEL_TO_STATUS: Record<Exclude<EmailLabel, "other">, Status> = {
  applied: "applied",
  rejection: "rejected",
  interview: "interview",
  assessment: "assessment",
  offer: "offer",
};

export interface EmailLite {
  id: string;
  from: string; // "Waymo Recruiting <no-reply@greenhouse.io>"
  subject: string;
  body: string; // plain text, on-device only
  date: number;
}

const RULES: { label: Exclude<EmailLabel, "other">; re: RegExp; weight: number }[] = [
  { label: "offer", re: /\b(pleased|delighted|excited) to (extend|offer)|offer letter|job offer|extend(ing)? (you )?an offer\b/i, weight: 5 },
  { label: "rejection", re: /\b(unfortunately|regret to inform|not (be )?moving forward|move forward with other candidates|decided to (pursue|proceed with) other|position has been filled|will not be proceeding|not selected|decided not to)\b/i, weight: 4 },
  { label: "assessment", re: /\b(online assessment|coding (challenge|assessment|test)|take[- ]home|hackerrank|codesignal|codility|hirevue|karat|technical assessment|complete (the|this|an) assessment)\b/i, weight: 3 },
  { label: "interview", re: /\b(schedule (an? |your )?(interview|call|chat)|interview (invitation|request)|invite you to (an? )?interview|phone screen|availability for (an? )?(interview|call)|calendly|book a time|next round|onsite interview|recruiter (call|screen))\b/i, weight: 3 },
  { label: "applied", re: /\b(thank(s| you) for (applying|your application|your interest)|application (has been |was )?(received|submitted)|we('ve| have) received your application|received your application)\b/i, weight: 1 },
];

export function classifyByRules(e: Pick<EmailLite, "subject" | "body">): { label: EmailLabel; confidence: number } {
  const text = `${e.subject}\n${e.body.slice(0, 6000)}`;
  let best: { label: EmailLabel; score: number } = { label: "other", score: 0 };
  for (const r of RULES) {
    const hits = text.match(new RegExp(r.re.source, "gi"))?.length ?? 0;
    const score = hits * r.weight;
    if (score > best.score) best = { label: r.label, score };
  }
  // "Thanks for applying ... unfortunately" -> rejection wins by weight.
  return { label: best.label, confidence: best.label === "other" ? 0 : Math.min(1, 0.4 + best.score / 10) };
}

/** Gmail search for application emails (ATS senders + typical subjects), recent only. */
export function gmailQuery(days: number, companyNames: string[]): string {
  const senders = ["greenhouse.io", "lever.co", "ashbyhq.com", "myworkday.com", "workday.com", "smartrecruiters.com", "icims.com", "jobvite.com", "workablemail.com", "hire.lever.co"];
  const subjects = ["application", "applying", "interview", "assessment", "offer", "candidacy", "next steps"];
  const companies = companyNames
    .filter((c) => c.length >= 3)
    .slice(0, 25)
    .map((c) => `"${c.replace(/"/g, "")}"`);
  const parts = [...senders.map((s) => `from:${s}`), `subject:(${subjects.join(" OR ")})`, ...(companies.length ? [`(${companies.join(" OR ")})`] : [])];
  return `newer_than:${days}d -in:chats -category:promotions (${parts.join(" OR ")})`;
}

function senderDomain(from: string): string {
  const m = from.match(/@([a-z0-9.-]+)/i);
  return m ? m[1].toLowerCase() : "";
}

const ATS_DOMAINS = /(greenhouse|lever|ashbyhq|workday|myworkday|smartrecruiters|icims|jobvite|workable)/i;

/**
 * Find the tracker card an email is about: company name in sender/subject/body, tie-broken by role title.
 * Returns null when ambiguous rather than guessing.
 */
export function matchEmailToApplication(e: EmailLite, apps: Application[]): Application | null {
  const domain = senderDomain(e.from);
  const head = `${e.from}\n${e.subject}`;
  const text = `${head}\n${e.body.slice(0, 4000)}`;
  const scored = apps
    .map((a) => {
      let score = 0;
      const companyKey = a.company.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (companyKey.length >= 3 && domain.replace(/[^a-z0-9]/g, "").includes(companyKey) && !ATS_DOMAINS.test(domain)) score += 5;
      if (containsTerm(head, a.company)) score += 4;
      else if (containsTerm(text, a.company)) score += 2;
      if (a.title && containsTerm(text, a.title)) score += 3;
      // Emails after the application are much more likely to be about it.
      if (a.appliedAt && e.date >= a.appliedAt - 86_400_000) score += 1;
      return { a, score };
    })
    .filter((x) => x.score >= 4)
    .sort((x, y) => y.score - x.score);
  if (!scored.length) return null;
  if (scored.length > 1 && scored[0].score === scored[1].score) return null; // ambiguous
  return scored[0].a;
}

/** Decode Gmail's base64url body data (browser + node). */
export function decodeBase64Url(data: string): string {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
  const bin = typeof atob === "function" ? atob(b64) : Buffer.from(b64, "base64").toString("binary");
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
