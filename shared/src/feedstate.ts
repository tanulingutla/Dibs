/**
 * Pure decisions behind the shared-feed poller (unit tested; the Cloud Function only does I/O around them).
 */
import { MAX_SEEN_IDS } from "./radar";

export interface FeedDiff<T> {
  /** Postings not seen before on this board. Empty on the first look (baseline: nothing is "new"). */
  fresh: T[];
  /** Seen ids to store: current ids first, then extra links, then older ids, capped. */
  nextSeen: string[];
}

export function diffFeed<T extends { externalId: string }>(seen: string[] | null, jobs: T[], extraSeen: string[] = [], max = MAX_SEEN_IDS): FeedDiff<T> {
  const seenSet = seen ? new Set(seen) : null;
  const fresh = seenSet ? jobs.filter((j) => !seenSet.has(j.externalId)) : [];
  const nextSeen = [...new Set([...jobs.map((j) => j.externalId), ...extraSeen, ...(seen ?? [])])].slice(0, max);
  return { fresh, nextSeen };
}

/** Minutes to wait after N consecutive failures: 2, 4, 8, 16, 32, then 60. */
export function backoffMinutes(failures: number): number {
  return Math.min(60, 2 ** Math.max(1, failures));
}

/** A board that 404s three times in a row is treated as gone (checked daily instead). */
export function isGone(status: number | null, failures: number): boolean {
  return status === 404 && failures >= 3;
}
