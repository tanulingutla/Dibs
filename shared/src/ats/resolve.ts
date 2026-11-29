import type { AtsRef } from "./types";

/**
 * Find a company's official job board from just its name ("Stripe", "Scale AI").
 * We try the public board APIs of Greenhouse, Ashby and Lever with likely board names.
 * These are the same official, company-published feeds the radar polls, so a hit is authoritative.
 */

/** Board-name guesses: "Scale AI, Inc." -> ["scaleai", "scale-ai", "scale"]. */
export function slugCandidates(name: string): string[] {
  const n = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[,.]+/g, " ")
    .trim();
  const words = n.split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.length) return [];
  const SUFFIX = new Set(["inc", "llc", "ltd", "corp", "corporation", "co", "company", "gmbh", "plc", "limited"]);
  const core = words.filter((w, i) => !(i > 0 && SUFFIX.has(w)));
  const out = [core.join(""), core.join("-"), words.join("")];
  // "Acme Technologies" / "Acme Labs" / "Acme HQ" are often boarded under the first word.
  if (core.length > 1 && ["technologies", "technology", "labs", "hq", "ai", "inc", "software", "systems"].includes(core[core.length - 1])) {
    out.push(core.slice(0, -1).join(""), core.slice(0, -1).join("-"));
  }
  return [...new Set(out.filter((s) => s.length >= 2))].slice(0, 5);
}

export interface ProbeRequest {
  kind: "greenhouse" | "ashby" | "lever" | "recruitee" | "workable" | "personio";
  slug: string;
  url: string;
  method: "GET" | "HEAD";
}

/** Cheapest request that tells whether a board exists (200) or not (404). */
export function probeRequests(slug: string): ProbeRequest[] {
  const s = encodeURIComponent(slug);
  return [
    { kind: "greenhouse", slug, url: `https://boards-api.greenhouse.io/v1/boards/${s}`, method: "GET" },
    { kind: "ashby", slug, url: `https://api.ashbyhq.com/posting-api/job-board/${s}`, method: "HEAD" },
    { kind: "lever", slug, url: `https://api.lever.co/v0/postings/${s}?limit=1&mode=json`, method: "GET" },
    { kind: "workable", slug, url: `https://apply.workable.com/api/v1/widget/accounts/${s}`, method: "GET" },
    { kind: "recruitee", slug, url: `https://${s}.recruitee.com/api/offers/`, method: "HEAD" },
    { kind: "personio", slug, url: `https://${s}.jobs.personio.de/xml`, method: "HEAD" },
  ];
}

export function boardUrl(kind: ProbeRequest["kind"], slug: string): string {
  if (kind === "greenhouse") return `https://boards.greenhouse.io/${slug}`;
  if (kind === "ashby") return `https://jobs.ashbyhq.com/${slug}`;
  if (kind === "workable") return `https://apply.workable.com/${slug}/`;
  if (kind === "recruitee") return `https://${slug}.recruitee.com/`;
  if (kind === "personio") return `https://${slug}.jobs.personio.de/`;
  return `https://jobs.lever.co/${slug}`;
}

export interface ResolvedBoard {
  ref: AtsRef;
  careersUrl: string;
}

/** Returns true when the URL answers 2xx. Must not throw for 404s. */
export type Probe = (req: ProbeRequest) => Promise<boolean>;

/**
 * Try every (slug, ATS) pair in parallel; prefer the most literal slug, then Greenhouse > Ashby > Lever > Workable > Recruitee.
 * Returns null when no official board is found (the user can paste the careers page link instead).
 */
export async function resolveCompanyByName(
  name: string,
  probe: Probe,
  /** Optional: number of open jobs on a Greenhouse board (cheap), used to skip abandoned boards. */
  countGreenhouse?: (slug: string) => Promise<number>,
): Promise<ResolvedBoard | null> {
  const reqs = slugCandidates(name).flatMap(probeRequests);
  const ok = await Promise.all(reqs.map((r) => probe(r).catch(() => false)));
  const hits = reqs.filter((_, i) => ok[i]);
  let hit = hits[0];
  // Companies that moved ATS often leave an old Greenhouse board with a stray posting or two.
  if (hit?.kind === "greenhouse" && countGreenhouse) {
    const other = hits.find((h) => h.kind !== "greenhouse");
    if (other && (await countGreenhouse(hit.slug).catch(() => 99)) < MIN_ACTIVE_JOBS) hit = other;
  }
  return hit ? { ref: { kind: hit.kind, token: hit.slug }, careersUrl: boardUrl(hit.kind, hit.slug) } : null;
}

const MIN_ACTIVE_JOBS = 3;

export const greenhouseJobsUrl = (slug: string) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`;

/** Split the "add companies" box into career URLs and bare company names. */
export function splitUrlsAndNames(text: string): { urls: string[]; names: string[] } {
  const urls: string[] = [];
  const names: string[] = [];
  for (const raw of text.split(/\n+/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/https?:\/\//i.test(line) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(line)) urls.push(line);
    else
      for (const n of line.split(/\s*[,;]\s*/))
        if (n.trim() && !/^(inc|llc|ltd|corp|co|plc|gmbh)\.?$/i.test(n.trim())) names.push(n.trim().slice(0, 100));
  }
  return { urls, names: [...new Set(names)] };
}
