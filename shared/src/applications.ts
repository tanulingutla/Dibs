/**
 * Application tracker model, shared by the app (UI + Gmail sync) and Cloud Functions.
 * Times are epoch milliseconds so the same math works in the browser and on the server.
 */

export const STATUSES = ["found", "applied", "assessment", "interview", "offer", "rejected"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<Status, string> = {
  found: "Found",
  applied: "Applied",
  assessment: "Assessment",
  interview: "Interview",
  offer: "Offer",
  rejected: "Rejected",
};

/** Who/what moved the card: the user, the "Apply" button, Gmail classification, or the radar. */
export type ChangeSource = "user" | "apply" | "gmail" | "radar";

export interface StatusChange {
  status: Status;
  at: number;
  by: ChangeSource;
  /** Optional context, e.g. the email subject that triggered a Gmail update (never the body). */
  note?: string;
}

export interface Application {
  id: string;
  company: string;
  title: string;
  url: string;
  location: string;
  status: Status;
  /** How the card was created. */
  source: "manual" | "radar" | "tab";
  /** Radar job id, when the card came from a detected posting. */
  jobId: string | null;
  /** When the posting went live (from the ATS feed), if known. */
  postedAt: number | null;
  /** First time the status became "applied" (or later). */
  appliedAt: number | null;
  /** First reply from the company after applying (any non-applied status change). */
  firstResponseAt: number | null;
  createdAt: number;
  updatedAt: number;
  notes: string;
  history: StatusChange[];
}

export type NewApplication = Pick<Application, "company" | "title"> &
  Partial<Pick<Application, "url" | "location" | "status" | "source" | "jobId" | "postedAt" | "notes">> & {
    /** Backdate the applied time for jobs applied to before using the app. */
    appliedAt?: number | null;
  };

const ORDER: Record<Status, number> = { found: 0, applied: 1, assessment: 2, interview: 3, offer: 4, rejected: 4 };

export function isTerminal(s: Status) {
  return s === "offer" || s === "rejected";
}

/** Has the user applied (i.e. status is applied or beyond)? */
export function hasApplied(s: Status) {
  return ORDER[s] >= 1;
}

export function createApplication(input: NewApplication, now: number, id = ""): Application {
  const status = input.status ?? "found";
  const appliedAt = hasApplied(status) ? (input.appliedAt ?? now) : null;
  return {
    id,
    company: input.company.trim(),
    title: input.title.trim(),
    url: (input.url ?? "").trim(),
    location: (input.location ?? "").trim(),
    status,
    source: input.source ?? "manual",
    jobId: input.jobId ?? null,
    postedAt: input.postedAt ?? null,
    appliedAt,
    firstResponseAt: hasApplied(status) && status !== "applied" ? now : null,
    createdAt: now,
    updatedAt: now,
    notes: (input.notes ?? "").trim(),
    history: [{ status, at: status === "applied" && appliedAt ? appliedAt : now, by: "user" }],
  };
}

/**
 * Move an application to a new status, recording history and the derived timestamps.
 * Returns the same object if nothing changes.
 *
 * Automatic sources (gmail/radar) never move a card backwards (e.g. a late "thanks for applying"
 * email must not undo an interview) and never reopen a closed card; the user always can.
 */
export function transition(app: Application, to: Status, by: ChangeSource, at: number, note?: string): Application {
  if (app.status === to) return app;
  const automatic = by === "gmail" || by === "radar";
  if (automatic && (isTerminal(app.status) || ORDER[to] < ORDER[app.status])) return app;

  const appliedAt = app.appliedAt ?? (hasApplied(to) ? at : null);
  const isReply = hasApplied(app.status) && to !== "applied" && to !== "found";
  return {
    ...app,
    status: to,
    appliedAt,
    firstResponseAt: app.firstResponseAt ?? (isReply ? at : null),
    updatedAt: at,
    history: [...app.history, { status: to, at, by, ...(note ? { note } : {}) }],
  };
}

export const STALE_DAYS = 14;
const DAY = 86_400_000;

/** Applied, no reply yet, and applied more than `days` ago. */
export function isStale(app: Application, now: number, days = STALE_DAYS): boolean {
  return app.status === "applied" && app.appliedAt !== null && now - app.appliedAt > days * DAY;
}

export function daysSince(t: number | null, now: number): number | null {
  return t === null ? null : Math.floor((now - t) / DAY);
}

export function countByStatus(apps: Application[]): Record<Status, number> {
  const out = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  for (const a of apps) out[a.status]++;
  return out;
}
