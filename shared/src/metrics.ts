import { hasApplied, isStale, type Application, type Status } from "./applications";

const DAY = 86_400_000;
const STAGE_ORDER: Status[] = ["applied", "assessment", "interview", "offer"];

/** Did this application ever reach `stage` (from its history or current status)? */
export function reached(a: Application, stage: Status): boolean {
  const was = (s: Status) => a.status === s || a.history.some((h) => h.status === s);
  if (was(stage)) return true;
  // Only safe inferences: any later stage implies "applied"; an offer implies an interview.
  // (An interview does NOT imply there was an assessment.)
  if (stage === "applied") return was("assessment") || was("interview") || was("offer") || (a.status === "rejected" && a.appliedAt !== null);
  if (stage === "interview") return was("offer");
  return false;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface Metrics {
  total: number;
  funnel: { stage: Status; count: number }[];
  rejected: number;
  applied: number;
  responded: number;
  /** responded / applied, 0..1 (null if nothing applied) */
  responseRate: number | null;
  medianDaysToResponse: number | null;
  speed: {
    /** applications with an exact posting time and an applied time */
    sample: number;
    medianMinutes: number | null;
    within60: number;
    within24h: number;
  };
  perCompany: { company: string; applied: number; responses: number; interviews: number; offers: number; rejections: number; lastActivity: number }[];
  stale: Application[];
  weekly: { weekStart: number; applied: number }[];
}

function startOfWeek(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
  return d.getTime();
}

export function computeMetrics(apps: Application[], now: number, weeks = 8): Metrics {
  const appliedApps = apps.filter((a) => hasApplied(a.status) || a.appliedAt !== null);
  const responded = appliedApps.filter((a) => a.firstResponseAt !== null);
  const daysToResponse = responded.map((a) => (a.firstResponseAt! - a.appliedAt!) / DAY).filter((d) => d >= 0);

  const speedMins = apps
    .filter((a) => a.postedAt !== null && a.appliedAt !== null && a.appliedAt >= a.postedAt)
    .map((a) => (a.appliedAt! - a.postedAt!) / 60_000);

  const companies = new Map<string, Metrics["perCompany"][number]>();
  for (const a of apps) {
    const key = a.company.trim();
    const row = companies.get(key.toLowerCase()) ?? { company: key, applied: 0, responses: 0, interviews: 0, offers: 0, rejections: 0, lastActivity: 0 };
    if (hasApplied(a.status) || a.appliedAt) row.applied++;
    if (a.firstResponseAt) row.responses++;
    if (reached(a, "interview")) row.interviews++;
    if (reached(a, "offer")) row.offers++;
    if (a.status === "rejected") row.rejections++;
    row.lastActivity = Math.max(row.lastActivity, a.updatedAt);
    companies.set(key.toLowerCase(), row);
  }

  const thisWeek = startOfWeek(now);
  const weekly = Array.from({ length: weeks }, (_, i) => {
    // Step in calendar days (not fixed ms) so DST changes don't shift week boundaries.
    const d = new Date(thisWeek);
    d.setDate(d.getDate() - (weeks - 1 - i) * 7);
    const weekStart = d.getTime();
    return { weekStart, applied: appliedApps.filter((a) => a.appliedAt && startOfWeek(a.appliedAt) === weekStart).length };
  });

  return {
    total: apps.length,
    funnel: STAGE_ORDER.map((stage) => ({ stage, count: apps.filter((a) => reached(a, stage)).length })),
    rejected: apps.filter((a) => a.status === "rejected").length,
    applied: appliedApps.length,
    responded: responded.length,
    responseRate: appliedApps.length ? responded.length / appliedApps.length : null,
    medianDaysToResponse: median(daysToResponse),
    speed: {
      sample: speedMins.length,
      medianMinutes: median(speedMins),
      within60: speedMins.filter((m) => m <= 60).length,
      within24h: speedMins.filter((m) => m <= 1440).length,
    },
    perCompany: [...companies.values()].sort((a, b) => b.applied - a.applied || b.lastActivity - a.lastActivity),
    stale: apps.filter((a) => isStale(a, now)).sort((a, b) => (a.appliedAt ?? 0) - (b.appliedAt ?? 0)),
    weekly,
  };
}
