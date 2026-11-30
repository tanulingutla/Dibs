import { feedKey } from "./ats/detect";
import { formatAgo, jobDocId, matchesFilters, minutesSince, newJobs, type RadarFilters } from "./ats/match";
import type { AtsRef, NormalizedJob } from "./ats/types";
import type { QuickFit } from "./fit";
import { analyzePosting, type PostingAnalysis } from "./posting";

/** users/{uid}/companies/{companyId} */
export interface CompanyDoc {
  name: string;
  careersUrl: string;
  /** null while the ATS is still being detected (status "pending"). */
  ats: AtsRef | null;
  status: "pending" | "ok" | "custom" | "error";
  /** Every externalId seen in the last poll. null = never polled (next poll is a baseline). */
  seenIds: string[] | null;
  jobCount: number;
  lastPolledAt: number | null;
  lastError: string | null;
  addedAt: number;
  /** Custom (no-feed) companies: last AI scan result meta, for the badge. */
  lastScan?: { source: string; latencyMs: number; at: number } | null;
}

/** users/{uid}/jobs/{jobId}: only jobs that match the user's filters are stored. */
export interface JobDoc extends NormalizedJob {
  companyId: string;
  company: string;
  feed: string;
  source: "feed" | "ai-scan";
  /** True if it appeared after the baseline poll, i.e. a genuinely new posting. */
  isNew: boolean;
  firstSeenAt: number;
  notifiedAt: number | null;
  dismissed: boolean;
  /** Structured reading of the posting (rules at first; the server upgrades it to AI). */
  analysis?: PostingAnalysis | null;
  /** Why the user dismissed it (feedback that tunes their filters). */
  dismissReason?: "role" | "level" | "location" | "skills" | "company" | null;
}

export interface PollPlan {
  seenIds: string[];
  /** Jobs to upsert (new matches + baseline/rematch matches). */
  upserts: { id: string; job: JobDoc }[];
  /** Subset of upserts that are genuinely new (for notifications). */
  newMatches: { id: string; job: JobDoc }[];
  jobCount: number;
}

export const MAX_SEEN_IDS = 5000;
export const MAX_BASELINE_MATCHES = 60;
/** Only postings from the last 2 days are shown, stored and emailed. */
export const MAX_POSTING_AGE_MS = 2 * 24 * 3_600_000;

/**
 * Is this posting within the freshness window? Postings without a date count as fresh only when
 * they were just detected (we know they're new because they weren't on the board before).
 */
export function isFresh(postedAt: number | null, now: number, maxAgeMs = MAX_POSTING_AGE_MS, justDetected = false): boolean {
  if (postedAt === null) return justDetected;
  return now - postedAt <= maxAgeMs;
}

export function feedOf(company: Pick<CompanyDoc, "ats" | "careersUrl">): string {
  return company.ats ? feedKey(company.ats) : `custom:${company.careersUrl}`;
}

/**
 * Decide what to store after fetching a company's current jobs.
 * - First poll (seenIds === null) is a baseline: open matching roles are stored with isNew=false.
 * - Later polls store only unseen jobs that match, with isNew=true.
 * - `rematch` (after the user changes filters) re-stores all currently open matching roles as not-new.
 */
export function planPoll(
  companyId: string,
  company: Pick<CompanyDoc, "name" | "ats" | "careersUrl" | "seenIds">,
  jobs: NormalizedJob[],
  filters: RadarFilters,
  now: number,
  opts: { rematch?: boolean; source?: JobDoc["source"]; maxAgeMs?: number } = {},
): PollPlan {
  const feed = feedOf(company);
  const make = (j: NormalizedJob, isNew: boolean): { id: string; job: JobDoc } => ({
    id: jobDocId(feed, j.externalId),
    job: {
      ...j,
      companyId,
      company: company.name,
      feed,
      source: opts.source ?? "feed",
      isNew,
      firstSeenAt: now,
      notifiedAt: null,
      dismissed: false,
      analysis: analyzePosting(j),
    },
  });

  const matching = jobs.filter((j) => matchesFilters(j, filters));
  // New to us AND (if a window is set) posted recently: a re-published old posting isn't news.
  const fresh = newJobs(matching, company.seenIds).filter((j) => !opts.maxAgeMs || isFresh(j.postedAt, now, opts.maxAgeMs, true));
  const newMatches = fresh.map((j) => make(j, true));

  let upserts = newMatches;
  if (company.seenIds === null || opts.rematch) {
    const freshIds = new Set(fresh.map((j) => j.externalId));
    const baseline = matching
      .filter((j) => !freshIds.has(j.externalId))
      // Currently open roles are kept only if they were posted inside the window (when one is set).
      .filter((j) => !opts.maxAgeMs || isFresh(j.postedAt, now, opts.maxAgeMs))
      .sort((a, b) => (b.postedAt ?? 0) - (a.postedAt ?? 0))
      .slice(0, MAX_BASELINE_MATCHES)
      .map((j) => make(j, false));
    upserts = [...newMatches, ...baseline];
  }

  // Accumulate (current first, then previously seen) rather than replace: feeds can be partial
  // (Workday page cap, a failed page), and a job missing from one poll must not re-alert later.
  const current = jobs.map((j) => j.externalId);
  const currentSet = new Set(current);
  const carried = (company.seenIds ?? []).filter((id) => !currentSet.has(id));

  return {
    seenIds: [...current, ...carried].slice(0, MAX_SEEN_IDS),
    upserts,
    newMatches,
    jobCount: jobs.length,
  };
}

// ---------------- New-job email (Trigger Email extension "mail" doc) ----------------

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export interface MailDoc {
  to: string;
  message: { subject: string; text: string; html: string };
}

export function buildNewJobsEmail(
  to: string,
  jobs: { id: string; job: JobDoc }[],
  now: number,
  dashboardUrl: string,
  /** Per job id: which of the user's projects fit and what's missing (from quickFit). */
  fits: Record<string, QuickFit> = {},
  opts: { unsubscribeUrl?: string; more?: number; test?: boolean; resumes?: Record<string, string> } = {},
): MailDoc {
  const resumes = opts.resumes ?? {};
  const attached = Object.keys(resumes).length;
  const sorted = [...jobs].sort((a, b) => (b.job.postedAt ?? 0) - (a.job.postedAt ?? 0));
  const first = sorted[0].job;
  const subject =
    (opts.test ? "[Test] " : "") +
    (sorted.length === 1
      ? `New: ${first.title} at ${first.company} (${formatAgo(first.postedAt, now, first.postedAtPrecision)})`
      : `${sorted.length} new matching jobs, incl. ${first.title} at ${first.company}`);
  const base = dashboardUrl.replace(/\/$/, "");
  const deepLink = (id: string) => `${base}/open?job=${encodeURIComponent(id)}`;

  const text = [
    `Dibs found ${sorted.length} new job${sorted.length === 1 ? "" : "s"} matching your profile:`,
    ...(attached ? [`A one-page resume for ${attached === 1 ? "this role is" : "each of the top roles is"} attached. It uses your Experience word for word; nothing is added.`] : []),
    "",
    ...sorted.flatMap(({ id, job }) => [
      `• ${job.title} | ${job.company}${job.location ? ` | ${job.location}` : ""}`,
      `  ${describeAge(job, now)}`,
      ...fitText(fits[id]),
      ...(resumes[id] ? [`  Resume attached: ${resumes[id]}`] : []),
      `  Apply (official): ${job.applyUrl}`,
      `  Open in Dibs: ${deepLink(id)}`,
      "",
    ]),
    ...(opts.more ? [`${opts.more} more on your radar: ${base}/?tab=radar`, ""] : []),
    "Links go to the company's own careers site or applicant tracking system only.",
    `Change what you're alerted about: ${base}/?tab=profile`,
    ...(opts.unsubscribeUrl ? [`Unsubscribe from job alerts: ${opts.unsubscribeUrl}`] : []),
  ].join("\n");

  const rows = sorted
    .map(
      ({ id, job }) => `
      <tr><td style="padding:14px 0;border-bottom:1px solid #eee">
        <div style="font-size:16px;font-weight:600;color:#1c1c1a">${esc(job.title)}</div>
        <div style="color:#555;margin:2px 0 6px">${esc(job.company)}${job.location ? ` · ${esc(job.location)}` : ""}</div>
        <div style="color:#4b7a0c;font-weight:600;font-size:13px;margin-bottom:10px">${esc(describeAge(job, now))}</div>
        ${fitHtml(fits[id])}
        ${resumes[id] ? `<div style="font-size:13px;color:#333;margin:0 0 10px"> Resume attached: <strong>${esc(resumes[id])}</strong></div>` : ""}
        <a href="${esc(job.applyUrl)}" style="background:#a6e22e;color:#0f1406;text-decoration:none;padding:8px 14px;border-radius:5px;font-weight:600;display:inline-block">Apply on official site</a>
        <a href="${esc(deepLink(id))}" style="color:#4b7a0c;margin-left:12px;font-weight:600">Tailor resume in Dibs</a>
      </td></tr>`,
    )
    .join("");

  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f7f7f4;margin:0;padding:24px">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#fff;border-radius:10px;padding:20px 24px">
    <tr><td style="font-size:13px;color:#888;text-transform:uppercase;letter-spacing:.05em">Dibs</td></tr>
    <tr><td style="font-size:20px;font-weight:700;padding:6px 0 4px">${sorted.length} new job${sorted.length === 1 ? "" : "s"} for you</td></tr>${attached ? `<tr><td style="font-size:13px;color:#555;padding-bottom:6px">A one-page resume for ${attached === 1 ? "this role is" : "each of the top roles is"} attached. It uses your Experience word for word; nothing is added.</td></tr>` : ""}
    ${rows}
    <tr><td style="color:#888;font-size:12px;padding-top:14px">Apply links go to the company's own careers site / applicant tracking system only.
    <a href="${esc(base)}/?tab=profile" style="color:#888">Change what you're alerted about</a>${
      opts.unsubscribeUrl ? ` · <a href="${esc(opts.unsubscribeUrl)}" style="color:#888">Unsubscribe</a>` : ""
    }.</td></tr>${opts.more ? `<tr><td style="padding-top:8px"><a href="${esc(base)}/?tab=radar" style="color:#4b7a0c;font-weight:600">${opts.more} more matching jobs on your radar</a></td></tr>` : ""}
  </table></body></html>`;

  return { to, message: { subject, text, html } };
}

function describeAge(job: JobDoc, now: number): string {
  if (job.postedAt === null) return "Just detected (posting time not published)";
  if (job.postedAtPrecision === "day") return `${formatAgo(job.postedAt, now, "day")[0].toUpperCase()}${formatAgo(job.postedAt, now, "day").slice(1)}`;
  const m = minutesSince(job.postedAt, now)!;
  return m < 120 ? `Posted ${m} minute${m === 1 ? "" : "s"} ago` : `Posted ${formatAgo(job.postedAt, now).replace("posted ", "")}`;
}

const strongList = (f: QuickFit) => f.strengths.slice(0, 6).map((s) => (s.proof.length ? `${s.skill} (${s.proof.join(", ")})` : s.skill));
const ICON = { good: "✓", warn: "!", bad: "✕", info: "·" } as const;
const COLOR = { good: "#1f8a5b", warn: "#a86a00", bad: "#b3261e", info: "#555" } as const;

function fitText(f: QuickFit | undefined): string[] {
  if (!f) return [];
  const out: string[] = [];
  if (f.blocked) out.push(`  ✕ ${f.blocked}`);
  else if (f.overallPct !== null) out.push(`  Fit: ${f.overallPct}%${f.matchPct !== null ? ` (skills ${f.matchPct}%)` : ""}`);
  for (const c of f.checks.filter((c) => c.label !== "Skills")) out.push(`  ${ICON[c.status]} ${c.label}: ${c.detail}`);
  if (f.strengths.length) out.push(`  Your strong areas: ${strongList(f).join("; ")}`);
  if (f.related.length) out.push(`  Close (related skill): ${f.related.slice(0, 4).map((r) => `${r.skill} (you know ${r.via})`).join("; ")}`);
  const missReq = f.missing.filter((s) => f.required.includes(s));
  const missPref = f.missing.filter((s) => !f.required.includes(s));
  if (missReq.length || missPref.length)
    out.push(`  Where you're lacking: ${[...missReq, ...missPref.map((s) => `${s} (nice to have)`)].slice(0, 7).join(", ")}`);
  if (f.unproven.length) out.push(`  You list these, but no project shows them yet: ${f.unproven.slice(0, 6).join(", ")}`);
  if (f.topRecords.length) out.push(`  Put these on your resume: ${f.topRecords.map((r) => r.title).join(", ")}`);
  return out;
}

function fitHtml(f: QuickFit | undefined): string {
  if (!f || (!f.skills.length && !f.checks.length)) return "";
  const row = (label: string, body: string, color = "#333") =>
    `<tr><td style="font-size:13px;color:#888;padding:3px 10px 3px 0;vertical-align:top;white-space:nowrap">${label}</td><td style="font-size:13px;color:${color};padding:3px 0">${body}</td></tr>`;
  const parts: string[] = [];
  if (f.blocked) parts.push(row("Heads up", `<strong>✕ ${esc(f.blocked)}</strong>`, COLOR.bad));
  else if (f.overallPct !== null)
    parts.push(row("Fit", `<strong>${f.overallPct}%</strong>${f.matchPct !== null ? ` <span style="color:#888">(skills ${f.matchPct}%; required skills count double)</span>` : ""}`));
  for (const c of f.checks.filter((c) => c.label !== "Skills")) parts.push(row(c.label, `${ICON[c.status]} ${esc(c.detail)}`, COLOR[c.status]));
  parts.push(row("Strong areas", f.strengths.length ? esc(strongList(f).join("; ")) : "none of this posting's skills are in your Vault yet", f.strengths.length ? COLOR.good : "#333"));
  if (f.related.length) parts.push(row("Close", esc(f.related.slice(0, 4).map((r) => `${r.skill} (you know ${r.via})`).join("; ")), COLOR.warn));
  const missReq = f.missing.filter((s) => f.required.includes(s));
  const missPref = f.missing.filter((s) => !f.required.includes(s));
  if (missReq.length) parts.push(row("Lacking", esc(missReq.slice(0, 6).join(", ")), COLOR.bad));
  if (missPref.length) parts.push(row("Nice to have", esc(missPref.slice(0, 6).join(", "))));
  if (f.unproven.length) parts.push(row("Needs proof", `${esc(f.unproven.slice(0, 6).join(", "))} <span style="color:#888">(you list these, but no project shows them)</span>`));
  if (f.topRecords.length) parts.push(row("Use on resume", f.topRecords.map((r) => `<strong>${esc(r.title)}</strong>`).join(", ")));
  return `<table role="presentation" style="background:#f7f7f4;border-radius:6px;padding:8px 10px;margin:0 0 10px;width:100%">${parts.join("")}</table>`;
}
