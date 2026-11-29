import { feedKey } from "./ats/detect";
import { formatAgo, jobDocId, matchesFilters, minutesSince, newJobs, type RadarFilters } from "./ats/match";
import type { AtsRef, NormalizedJob } from "./ats/types";
import type { QuickFit } from "./fit";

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
  opts: { rematch?: boolean; source?: JobDoc["source"] } = {},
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
    },
  });

  const matching = jobs.filter((j) => matchesFilters(j, filters));
  const fresh = newJobs(matching, company.seenIds);
  const newMatches = fresh.map((j) => make(j, true));

  let upserts = newMatches;
  if (company.seenIds === null || opts.rematch) {
    const freshIds = new Set(fresh.map((j) => j.externalId));
    const baseline = matching
      .filter((j) => !freshIds.has(j.externalId))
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
): MailDoc {
  const sorted = [...jobs].sort((a, b) => (b.job.postedAt ?? 0) - (a.job.postedAt ?? 0));
  const first = sorted[0].job;
  const subject =
    sorted.length === 1
      ? `New: ${first.title} at ${first.company} (${formatAgo(first.postedAt, now, first.postedAtPrecision)})`
      : `${sorted.length} new matching jobs, incl. ${first.title} at ${first.company}`;
  const base = dashboardUrl.replace(/\/$/, "");
  const deepLink = (id: string) => `${base}/open?job=${encodeURIComponent(id)}`;

  const text = [
    `Earlybird found ${sorted.length} new job${sorted.length === 1 ? "" : "s"} matching your filters:`,
    "",
    ...sorted.flatMap(({ id, job }) => [
      `• ${job.title} | ${job.company}${job.location ? ` | ${job.location}` : ""}`,
      `  ${describeAge(job, now)}`,
      ...fitText(fits[id]),
      `  Apply (official): ${job.applyUrl}`,
      `  Open in Earlybird: ${deepLink(id)}`,
      "",
    ]),
    "Links go to the company's own careers site or applicant tracking system only.",
    `Change filters or turn off alerts: ${base}/?tab=radar`,
  ].join("\n");

  const rows = sorted
    .map(
      ({ id, job }) => `
      <tr><td style="padding:14px 0;border-bottom:1px solid #eee">
        <div style="font-size:16px;font-weight:600;color:#1c1c1a">${esc(job.title)}</div>
        <div style="color:#555;margin:2px 0 6px">${esc(job.company)}${job.location ? ` · ${esc(job.location)}` : ""}</div>
        <div style="color:#d9622b;font-weight:600;font-size:13px;margin-bottom:10px">${esc(describeAge(job, now))}</div>
        ${fitHtml(fits[id])}
        <a href="${esc(job.applyUrl)}" style="background:#d9622b;color:#fff;text-decoration:none;padding:8px 14px;border-radius:6px;font-weight:600;display:inline-block">Apply on official site</a>
        <a href="${esc(deepLink(id))}" style="color:#d9622b;margin-left:12px;font-weight:600">Tailor resume in Earlybird</a>
      </td></tr>`,
    )
    .join("");

  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f7f7f4;margin:0;padding:24px">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#fff;border-radius:10px;padding:20px 24px">
    <tr><td style="font-size:13px;color:#888;text-transform:uppercase;letter-spacing:.05em">Earlybird job radar</td></tr>
    <tr><td style="font-size:20px;font-weight:700;padding:6px 0 4px">${sorted.length} new job${sorted.length === 1 ? "" : "s"} for you</td></tr>
    ${rows}
    <tr><td style="color:#888;font-size:12px;padding-top:14px">Apply links go to the company's own careers site / applicant tracking system only.
    <a href="${esc(base)}/?tab=radar" style="color:#888">Change filters or alerts</a>.</td></tr>
  </table></body></html>`;

  return { to, message: { subject, text, html } };
}

function describeAge(job: JobDoc, now: number): string {
  if (job.postedAt === null) return "Just detected (posting time not published)";
  if (job.postedAtPrecision === "day") return `${formatAgo(job.postedAt, now, "day")[0].toUpperCase()}${formatAgo(job.postedAt, now, "day").slice(1)}`;
  const m = minutesSince(job.postedAt, now)!;
  return m < 120 ? `Posted ${m} minute${m === 1 ? "" : "s"} ago` : `Posted ${formatAgo(job.postedAt, now).replace("posted ", "")}`;
}

function fitText(f: QuickFit | undefined): string[] {
  if (!f) return [];
  const out: string[] = [];
  if (f.matchPct !== null) out.push(`  Match: ${f.matchPct}% of the technologies in this posting are shown in your projects`);
  if (f.topRecords.length) out.push(`  Use these: ${f.topRecords.map((r) => `${r.title} (${r.matched.slice(0, 4).join(", ")})`).join("; ")}`);
  if (f.missing.length) out.push(`  You're missing: ${f.missing.slice(0, 6).join(", ")}`);
  if (f.unproven.length) out.push(`  On your skills list but no project shows it yet: ${f.unproven.slice(0, 6).join(", ")}`);
  return out;
}

function fitHtml(f: QuickFit | undefined): string {
  if (!f || (!f.skills.length && !f.topRecords.length)) return "";
  const row = (label: string, body: string) =>
    `<div style="font-size:13px;margin:3px 0;color:#333"><span style="color:#888">${label}</span> ${body}</div>`;
  const parts: string[] = [];
  if (f.matchPct !== null) parts.push(row("Match", `<strong>${f.matchPct}%</strong> of the posting's technologies are shown in your projects`));
  if (f.topRecords.length)
    parts.push(row("Use these", f.topRecords.map((r) => `<strong>${esc(r.title)}</strong> (${esc(r.matched.slice(0, 4).join(", "))})`).join(" · ")));
  else parts.push(row("Use these", "none of your Vault records match this posting's technologies yet"));
  if (f.missing.length) parts.push(row("Missing", `<span style="color:#b3261e">${esc(f.missing.slice(0, 6).join(", "))}</span>`));
  if (f.unproven.length) parts.push(row("Add proof for", esc(f.unproven.slice(0, 6).join(", ")) + " (on your skills list, but no project shows it)"));
  return `<div style="background:#f7f7f4;border-radius:6px;padding:8px 10px;margin:0 0 10px">${parts.join("")}</div>`;
}
