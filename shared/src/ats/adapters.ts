import { clip, htmlToText } from "./text";
import { MAX_DESCRIPTION_CHARS, type Adapter, type AtsKind, type AtsRef, type NormalizedJob } from "./types";

const enc = encodeURIComponent;
const isRemote = (...parts: (string | undefined | null)[]) => parts.some((p) => !!p && /\bremote\b/i.test(p));
const toMs = (iso: unknown): number | null => {
  if (typeof iso !== "string" && typeof iso !== "number") return null;
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

// ---------------- Greenhouse ----------------
// GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true
interface GhJob {
  id: number;
  title: string;
  absolute_url: string;
  updated_at?: string;
  first_published?: string | null;
  location?: { name?: string };
  content?: string;
  departments?: { name: string }[];
}

export const greenhouse: Adapter = {
  request: (ref) => ({ url: `https://boards-api.greenhouse.io/v1/boards/${enc(ref.token)}/jobs?content=true`, method: "GET" }),
  parse(json) {
    const jobs = ((json as { jobs?: GhJob[] }).jobs ?? []).map((j): NormalizedJob => {
      const first = toMs(j.first_published);
      const location = j.location?.name ?? "";
      return {
        externalId: String(j.id),
        title: j.title.trim(),
        location,
        department: j.departments?.[0]?.name ?? "",
        remote: isRemote(location, j.title),
        url: j.absolute_url,
        applyUrl: j.absolute_url,
        postedAt: first ?? toMs(j.updated_at),
        postedAtPrecision: first ? "exact" : j.updated_at ? "exact" : "unknown",
        description: clip(htmlToText(j.content ?? ""), MAX_DESCRIPTION_CHARS),
      };
    });
    return { jobs };
  },
};

// ---------------- Lever ----------------
// GET https://api.lever.co/v0/postings/{company}?mode=json
interface LeverJob {
  id: string;
  text: string;
  hostedUrl: string;
  applyUrl?: string;
  createdAt?: number;
  workplaceType?: string;
  categories?: { location?: string; team?: string; allLocations?: string[] };
  descriptionPlain?: string;
  descriptionBodyPlain?: string;
  additionalPlain?: string;
  lists?: { text: string; content: string }[];
}

export const lever: Adapter = {
  request: (ref) => ({ url: `https://api.lever.co/v0/postings/${enc(ref.token)}?mode=json`, method: "GET" }),
  parse(json) {
    const arr = Array.isArray(json) ? (json as LeverJob[]) : [];
    const jobs = arr.map((j): NormalizedJob => {
      const location = j.categories?.allLocations?.join(" / ") || j.categories?.location || "";
      const lists = (j.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`).join("\n\n");
      const description = [j.descriptionPlain ?? j.descriptionBodyPlain ?? "", lists, j.additionalPlain ?? ""].filter(Boolean).join("\n\n");
      return {
        externalId: j.id,
        title: j.text.trim(),
        location,
        department: j.categories?.team ?? "",
        remote: j.workplaceType === "remote" || isRemote(location),
        url: j.hostedUrl,
        applyUrl: j.applyUrl ?? j.hostedUrl,
        postedAt: toMs(j.createdAt),
        postedAtPrecision: j.createdAt ? "exact" : "unknown",
        description: clip(description.trim(), MAX_DESCRIPTION_CHARS),
      };
    });
    return { jobs };
  },
};

// ---------------- Ashby ----------------
// GET https://api.ashbyhq.com/posting-api/job-board/{name}
interface AshbyJob {
  id: string;
  title: string;
  location?: string;
  secondaryLocations?: { location?: string }[];
  department?: string;
  isRemote?: boolean;
  isListed?: boolean;
  publishedAt?: string;
  jobUrl: string;
  applyUrl?: string;
  descriptionPlain?: string;
}

export const ashby: Adapter = {
  request: (ref) => ({ url: `https://api.ashbyhq.com/posting-api/job-board/${enc(ref.token)}`, method: "GET" }),
  parse(json) {
    const arr = (json as { jobs?: AshbyJob[] }).jobs ?? [];
    const jobs = arr
      .filter((j) => j.isListed !== false)
      .map((j): NormalizedJob => {
        const locs = [j.location, ...(j.secondaryLocations ?? []).map((s) => s.location)].filter(Boolean) as string[];
        const location = locs.join(" / ");
        return {
          externalId: j.id,
          title: j.title.trim(),
          location,
          department: j.department ?? "",
          remote: !!j.isRemote || isRemote(location),
          url: j.jobUrl,
          applyUrl: j.applyUrl ?? j.jobUrl,
          postedAt: toMs(j.publishedAt),
          postedAtPrecision: j.publishedAt ? "exact" : "unknown",
          description: clip((j.descriptionPlain ?? "").trim(), MAX_DESCRIPTION_CHARS),
        };
      });
    return { jobs };
  },
};

// ---------------- Workday (best effort) ----------------
// POST https://{host}/wday/cxs/{tenant}/{site}/jobs  {limit, offset, searchText, appliedFacets}
// Workday has no official public API; this is the JSON endpoint its own career sites use.
interface WdPosting {
  title: string;
  externalPath: string;
  locationsText?: string;
  postedOn?: string;
  bulletFields?: string[];
}

export const WORKDAY_PAGE_SIZE = 20;
export const WORKDAY_MAX_PAGES = 3;

/** "Posted Today" | "Posted Yesterday" | "Posted 3 Days Ago" | "Posted 30+ Days Ago" -> ms (day precision) */
export function parseWorkdayPostedOn(text: string | undefined, now: number): number | null {
  if (!text) return null;
  const DAY = 86_400_000;
  if (/today/i.test(text)) return now;
  if (/yesterday/i.test(text)) return now - DAY;
  const m = text.match(/(\d+)\+?\s+days?\s+ago/i);
  return m ? now - Number(m[1]) * DAY : null;
}

export const workday: Adapter = {
  request: (ref, page) => ({
    url: `https://${ref.host}/wday/cxs/${enc(ref.token)}/${enc(ref.site ?? "")}/jobs`,
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ appliedFacets: {}, limit: WORKDAY_PAGE_SIZE, offset: page * WORKDAY_PAGE_SIZE, searchText: "" }),
  }),
  parse(json, ref, now, page) {
    const data = json as { total?: number; jobPostings?: WdPosting[] };
    const postings = data.jobPostings ?? [];
    const jobs = postings.map((p): NormalizedJob => {
      const url = `https://${ref.host}/${ref.site}${p.externalPath}`;
      const location = p.locationsText ?? "";
      return {
        externalId: p.bulletFields?.[0] || p.externalPath,
        title: p.title.trim(),
        location,
        department: "",
        remote: isRemote(location, p.title),
        url,
        applyUrl: url,
        postedAt: parseWorkdayPostedOn(p.postedOn, now),
        postedAtPrecision: p.postedOn ? "day" : "unknown",
        description: "",
      };
    });
    const total = data.total ?? 0;
    const hasMore = (page + 1) * WORKDAY_PAGE_SIZE < total && page + 1 < WORKDAY_MAX_PAGES && postings.length > 0;
    return { jobs, ...(hasMore ? { nextPage: page + 1 } : {}) };
  },
};

export const ADAPTERS: Partial<Record<AtsKind, Adapter>> = { greenhouse, lever, ashby, workday };

export function hasFeed(ref: AtsRef): boolean {
  return ref.kind !== "custom" && !!ADAPTERS[ref.kind] && (ref.kind !== "workday" || (!!ref.host && !!ref.site));
}

export type FetchJson = (req: { url: string; method: "GET" | "POST"; body?: string; headers?: Record<string, string> }) => Promise<unknown>;

/**
 * Fetch every page of a company's feed (Workday capped at WORKDAY_MAX_PAGES), deduped by externalId.
 * If a later page fails (e.g. Workday rate-limits with 429), the pages already fetched are returned;
 * only a failure on the first page throws.
 */
export async function fetchFeed(
  ref: AtsRef,
  fetchJson: FetchJson,
  now: number,
  opts: { pageDelayMs?: number } = {},
): Promise<NormalizedJob[]> {
  const adapter = ADAPTERS[ref.kind];
  if (!adapter) throw new Error(`No public feed for ${ref.kind}`);
  const delay = opts.pageDelayMs ?? (ref.kind === "workday" ? 600 : 0);
  const out = new Map<string, NormalizedJob>();
  let page: number | undefined = 0;
  while (page !== undefined) {
    if (page > 0 && delay) await new Promise((r) => setTimeout(r, delay));
    let json: unknown;
    try {
      json = await fetchJson(adapter.request(ref, page));
    } catch (e) {
      if (page === 0) throw e;
      break;
    }
    const res = adapter.parse(json, ref, now, page);
    for (const j of res.jobs) out.set(j.externalId, j);
    page = res.nextPage;
  }
  return [...out.values()];
}
