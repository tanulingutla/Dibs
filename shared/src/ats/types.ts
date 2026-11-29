export type AtsKind = "greenhouse" | "lever" | "ashby" | "workday" | "smartrecruiters" | "recruitee" | "workable" | "personio" | "custom";

/** Where a company's jobs come from. `custom` = no public feed; scanned with the AI page fallback. */
export interface AtsRef {
  kind: AtsKind;
  /** Greenhouse board token, Lever company, Ashby board name, Workday tenant, or the page URL for custom. */
  token: string;
  /** Workday only: e.g. "nvidia.wd5.myworkdayjobs.com" */
  host?: string;
  /** Workday only: career site id, e.g. "NVIDIAExternalCareerSite" */
  site?: string;
}

export interface NormalizedJob {
  /** Stable id inside the ATS (Greenhouse job id, Lever/Ashby uuid, Workday path). */
  externalId: string;
  title: string;
  location: string;
  department: string;
  remote: boolean;
  /** Official posting page on the company's ATS / careers site. */
  url: string;
  /** Official application form when the ATS exposes one (else same as url). */
  applyUrl: string;
  /** When the posting went live, epoch ms. */
  postedAt: number | null;
  /** "exact" from a timestamp; "day" when the ATS only says e.g. "Posted 3 Days Ago". */
  postedAtPrecision: "exact" | "day" | "unknown";
  /** Plain-text job description (truncated), used for skill extraction & tailoring. */
  description: string;
}

export interface FeedRequest {
  url: string;
  method: "GET" | "POST";
  body?: string;
  headers?: Record<string, string>;
  /** Return the body as text instead of parsing JSON (XML feeds). */
  text?: boolean;
}

export interface FeedPage {
  jobs: NormalizedJob[];
  /** Page index to request next, if the ATS paginates and there is more. */
  nextPage?: number;
}

export interface Adapter {
  request(ref: AtsRef, page: number): FeedRequest;
  parse(json: unknown, ref: AtsRef, now: number, page: number): FeedPage;
}

export const MAX_DESCRIPTION_CHARS = 12_000;
