import type { NormalizedJob } from "./types";
import { expandRoles } from "./roles";

export interface RadarFilters {
  /** Any of these must appear in the title (empty = all titles). */
  titleKeywords: string[];
  /** None of these may appear in the title. */
  excludeKeywords: string[];
  /** Any of these must appear in the location; "remote" also matches remote-flagged jobs (empty = anywhere). */
  locations: string[];
}

export const EMPTY_FILTERS: RadarFilters = { titleKeywords: [], excludeKeywords: [], locations: [] };

export function parseList(s: string): string[] {
  return [...new Set(s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean))];
}

const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9+#]+/g, " ").trim()} `;

/** Whole-word, case-insensitive containment (so "intern" does not match "internal", "ml" not "html"). */
export function containsTerm(haystack: string, term: string): boolean {
  const t = norm(term).trim();
  return !!t && norm(haystack).includes(` ${t} `);
}

const expandCache = new Map<string, string[]>();
const expanded = (keywords: string[]) => {
  const key = keywords.join("|");
  let v = expandCache.get(key);
  if (!v) expandCache.set(key, (v = expandRoles(keywords)));
  return v;
};

export function matchesFilters(job: Pick<NormalizedJob, "title" | "location" | "remote">, f: RadarFilters): boolean {
  // Role keywords also match their synonyms ("software engineer" -> SDE, Member of Technical Staff, ...).
  if (f.titleKeywords.length && !expanded(f.titleKeywords).some((k) => containsTerm(job.title, k))) return false;
  if (f.excludeKeywords.some((k) => containsTerm(job.title, k))) return false;
  if (f.locations.length) {
    const ok = f.locations.some((l) => (containsTerm(l, "remote") && job.remote) || containsTerm(job.location, l));
    if (!ok) return false;
  }
  return true;
}

/** Jobs not seen before. The first poll of a company is a baseline: nothing is "new". */
export function newJobs<T extends { externalId: string }>(jobs: T[], seen: Iterable<string> | null): T[] {
  if (seen === null) return [];
  const s = new Set(seen);
  return jobs.filter((j) => !s.has(j.externalId));
}

/** Stable Firestore doc id for a job (ids must not contain "/"). */
export function jobDocId(feed: string, externalId: string): string {
  return `${feed}:${externalId}`.replace(/[/\s#?[\]]+/g, "_").slice(0, 400);
}

export function minutesSince(t: number | null, now: number): number | null {
  return t === null ? null : Math.max(0, Math.round((now - t) / 60_000));
}

export function formatAgo(t: number | null, now: number, precision: NormalizedJob["postedAtPrecision"] = "exact"): string {
  if (t === null) return "posting time unknown";
  if (precision === "day") {
    const d = Math.round((now - t) / 86_400_000);
    return d <= 0 ? "posted today" : d === 1 ? "posted yesterday" : `posted ${d}d ago`;
  }
  const m = minutesSince(t, now)!;
  if (m < 60) return `posted ${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `posted ${h}h ago`;
  return `posted ${Math.round(h / 24)}d ago`;
}
