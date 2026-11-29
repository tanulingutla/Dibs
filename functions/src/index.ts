/**
 * Earlybird Cloud Functions
 *  - pollRadar:        every 2 minutes, fetch each followed company's PUBLIC job feed once (Greenhouse,
 *                      Lever, Ashby, Workday, SmartRecruiters, Recruitee, Workable, Personio), or read
 *                      schema.org JobPosting data from its own careers pages; diff against seen job ids;
 *                      analyze new postings (AI, once per posting, shared by all users); store matches;
 *                      email each user a fit summary via the Trigger Email extension ("mail" collection).
 *  - onCompanyAdded:   when a user adds a company, detect its job system (if needed) and run the
 *                      baseline poll immediately, so the Radar fills in within seconds.
 *
 * Only official sources are used: the job system's public API and the company's own careers pages.
 */
import { initializeApp } from "firebase-admin/app";
import { BulkWriter, FieldValue, getFirestore, type DocumentReference } from "firebase-admin/firestore";
import { getRemoteConfig } from "firebase-admin/remote-config";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { defineString } from "firebase-functions/params";
import { logger } from "firebase-functions";
import {
  analyzePosting,
  buildNewJobsEmail,
  companyNameFromRef,
  detectFromHtml,
  detectFromUrl,
  feedOf,
  fetchFeed,
  hasFeed,
  jobLinks,
  jobsFromJsonLd,
  MAX_SEEN_IDS,
  parseList,
  parseSmartrecruitersDetail,
  passesMinMatch,
  planPoll,
  quickFit,
  smartrecruitersDetailUrl,
  type AtsRef,
  type CompanyDoc,
  type FetchJson,
  type FitUser,
  type JobDoc,
  type NormalizedJob,
  type QuickFit,
  type RadarFilters,
  type UserProfile,
  type VaultRecord,
} from "../../shared/src/index";
import { analyzeWithAI, cosine, postingEmbedding, recordEmbeddings } from "./ai";

initializeApp();
const db = getFirestore();

const DASHBOARD_URL = defineString("DASHBOARD_URL", { default: "http://localhost:5173", description: "Hosted dashboard URL used in email links" });
const REGION = "us-central1";
const UA = "EarlybirdJobRadar/0.2 (job alerts; reads public job feeds and careers pages every 2 min)";
const FEED_CONCURRENCY = 8;
/** Per run caps keep each 2-minute run well inside its time limit and cost predictable. */
const MAX_AI_PER_RUN = 40;
const MAX_DETAIL_FETCHES_PER_FEED = 20;
const MAX_PAGE_FETCHES_PER_SITE = 15;

// ---------------- helpers ----------------

class HttpError extends Error {
  constructor(public status: number, url: string) {
    super(`HTTP ${status} from ${new URL(url).host}`);
  }
}

/**
 * Conditional requests: remember each feed's ETag (per warm instance) and send If-None-Match, so an
 * unchanged feed costs a 304 with no body instead of re-downloading megabytes every 2 minutes.
 */
const etagCache = new Map<string, { etag: string; body: unknown }>();
const ETAG_CACHE_MAX = 500;

const fetchJson: FetchJson = async (req) => {
  const cacheable = req.method === "GET";
  const cached = cacheable ? etagCache.get(req.url) : undefined;
  const res = await fetch(req.url, {
    method: req.method,
    body: req.body,
    headers: {
      "User-Agent": UA,
      Accept: req.text ? "application/xml, text/xml, */*" : "application/json",
      ...(cached ? { "If-None-Match": cached.etag } : {}),
      ...(req.headers ?? {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 304 && cached) return cached.body;
  if (!res.ok) throw new HttpError(res.status, req.url);
  const body = req.text ? await res.text() : await res.json();
  const etag = res.headers.get("etag");
  if (cacheable && etag) {
    if (etagCache.size >= ETAG_CACHE_MAX) etagCache.delete(etagCache.keys().next().value!);
    etagCache.set(req.url, { etag, body });
  }
  return body;
};

async function fetchHtml(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, signal: AbortSignal.timeout(15_000), redirect: "follow" });
  if (!res.ok) throw new HttpError(res.status, url);
  const text = await res.text();
  return text.slice(0, 2_000_000);
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

interface UserCtx {
  email: string | null;
  fit: FitUser;
  /** Only email jobs whose overall fit is at least this %. */
  minMatch: number;
  notify: boolean;
  filters: RadarFilters;
}

/** Default radar filters come from the Remote Config *server* template (falls back to built-ins). */
async function defaultFilters(): Promise<RadarFilters> {
  const defaults = { default_title_keywords: "engineer,developer", default_locations: "", default_exclude_keywords: "" };
  try {
    const template = await getRemoteConfig().getServerTemplate({ defaultConfig: defaults });
    const cfg = template.evaluate();
    return {
      titleKeywords: parseList(cfg.getString("default_title_keywords")),
      locations: parseList(cfg.getString("default_locations")),
      excludeKeywords: parseList(cfg.getString("default_exclude_keywords")),
    };
  } catch (e) {
    logger.warn("Remote Config server template unavailable; using built-in defaults", e);
    return { titleKeywords: parseList(defaults.default_title_keywords), locations: [], excludeKeywords: [] };
  }
}

function userLoader(fallback: RadarFilters) {
  const cache = new Map<string, Promise<UserCtx>>();
  return (uid: string) => {
    let p = cache.get(uid);
    if (!p) {
      p = db
        .doc(`users/${uid}`)
        .get()
        .then((s) => {
          const d = s.data() ?? {};
          const f = d.filters as Partial<RadarFilters> | undefined;
          const profile = (d.profile ?? {}) as Partial<UserProfile>;
          return {
            email: (d.notifyEmail as string) || (d.email as string) || null,
            notify: d.notify !== false,
            fit: {
              skills: Array.isArray(profile.skills) ? profile.skills : [],
              seniority: profile.seniority ?? "",
              needsSponsorship: profile.needsSponsorship === true,
            },
            minMatch: typeof profile.minMatch === "number" ? profile.minMatch : 0,
            filters: f
              ? { titleKeywords: f.titleKeywords ?? [], excludeKeywords: f.excludeKeywords ?? [], locations: f.locations ?? [] }
              : fallback,
          };
        });
      cache.set(uid, p);
    }
    return p;
  };
}

interface CompanyRow {
  ref: DocumentReference;
  uid: string;
  data: CompanyDoc;
}

/** Resolve a company whose job system isn't known yet by scanning its careers page for an embedded board. */
async function resolvePending(row: CompanyRow): Promise<CompanyRow> {
  const c = row.data;
  let ats: AtsRef | null = detectFromUrl(c.careersUrl);
  let error: string | null = null;
  if (!ats) {
    try {
      ats = detectFromHtml(await fetchHtml(c.careersUrl));
    } catch (e) {
      error = (e as Error).message;
    }
  }
  const status: CompanyDoc["status"] = ats && hasFeed(ats) ? "ok" : "custom";
  const update: Partial<CompanyDoc> = {
    ats: ats && hasFeed(ats) ? ats : { kind: "custom", token: c.careersUrl },
    status,
    // Custom careers pages are read via their schema.org JobPosting data (see pollCustomGroup).
    lastError: error,
    ...(ats && (!c.name || c.name === "Pending") ? { name: companyNameFromRef(ats) } : {}),
  };
  await row.ref.update(update);
  return { ...row, data: { ...c, ...update } };
}

type Upsert = { id: string; job: JobDoc };
type NewByUser = Map<string, Upsert[]>;

/** Shared per run: AI budget and per-posting results so each posting is analyzed once for all users. */
interface RunCtx {
  now: number;
  getUser: ReturnType<typeof userLoader>;
  writer: BulkWriter;
  newByUser: NewByUser;
  aiBudget: { left: number };
}

/**
 * Fill in what the list feed lacks, then analyze genuinely new postings with AI (cached per posting).
 * Mutates the given jobs in place; all users' copies of a posting share one object per id.
 */
async function enrich(feed: string, ats: AtsRef, upserts: Upsert[], newIds: Set<string>, ctx: RunCtx) {
  // SmartRecruiters lists have no descriptions; fetch them for the postings we store.
  if (ats.kind === "smartrecruiters") {
    const missing = upserts.filter((u) => !u.job.description).slice(0, MAX_DETAIL_FETCHES_PER_FEED);
    await pool(missing, 5, async (u) => {
      try {
        u.job.description = parseSmartrecruitersDetail(await fetchJson({ url: smartrecruitersDetailUrl(ats, u.job.externalId), method: "GET" }));
        u.job.analysis = analyzePosting(u.job);
      } catch (e) {
        logger.warn(`SmartRecruiters detail ${u.job.externalId} failed: ${(e as Error).message}`);
      }
    });
  }
  // AI reads only new postings (baseline ones keep the rules analysis), within the run's budget.
  const fresh = upserts.filter((u) => newIds.has(u.id) && u.job.description);
  await pool(fresh, 6, async (u) => {
    if (ctx.aiBudget.left <= 0) return;
    ctx.aiBudget.left--;
    const ai = await analyzeWithAI(feed, u.job);
    if (ai) u.job.analysis = ai;
  });
}

/** Plan + write for every user following one feed, given the feed's current jobs. */
async function writePlans(rows: CompanyRow[], jobs: NormalizedJob[], ctx: RunCtx, extra: { status: CompanyDoc["status"]; seenExtra?: string[]; jobCount?: number }) {
  const ats = rows[0].data.ats!;
  const feed = feedOf(rows[0].data);
  const plans = [];
  for (const r of rows) {
    const user = await ctx.getUser(r.uid);
    plans.push({ r, plan: planPoll(r.ref.id, r.data, jobs, user.filters, ctx.now) });
  }
  // One object per posting id across users, so enrichment happens once.
  const byId = new Map<string, Upsert>();
  const newIds = new Set<string>();
  for (const { plan } of plans) {
    for (const u of plan.upserts) if (!byId.has(u.id)) byId.set(u.id, { id: u.id, job: { ...u.job } });
    for (const m of plan.newMatches) newIds.add(m.id);
  }
  await enrich(feed, ats, [...byId.values()], newIds, ctx);

  for (const { r, plan } of plans) {
    const seenIds = extra.seenExtra ? [...new Set([...plan.seenIds, ...extra.seenExtra])].slice(0, MAX_SEEN_IDS) : plan.seenIds;
    ctx.writer.update(r.ref, { seenIds, jobCount: extra.jobCount ?? plan.jobCount, lastPolledAt: ctx.now, lastError: null, status: extra.status });
    const mine: Upsert[] = [];
    for (const u of plan.upserts) {
      const shared = byId.get(u.id)!;
      const job: JobDoc = { ...shared.job, companyId: u.job.companyId, company: u.job.company, isNew: u.job.isNew };
      ctx.writer.create(db.doc(`users/${r.uid}/jobs/${u.id}`), job);
      if (plan.newMatches.some((m) => m.id === u.id)) mine.push({ id: u.id, job });
    }
    if (mine.length) ctx.newByUser.set(r.uid, [...(ctx.newByUser.get(r.uid) ?? []), ...mine]);
  }
}

/** A job-system feed: fetch once, then plan for every user following it. */
async function pollFeedGroup(rows: CompanyRow[], ctx: RunCtx) {
  const ats = rows[0].data.ats!;
  let jobs: NormalizedJob[];
  try {
    jobs = await fetchFeed(ats, fetchJson, ctx.now);
  } catch (e) {
    const msg = (e as Error).message;
    logger.warn(`feed ${feedOf(rows[0].data)} failed: ${msg}`);
    for (const r of rows) {
      ctx.writer.update(r.ref, { lastError: msg, lastPolledAt: ctx.now, ...(e instanceof HttpError && e.status === 404 ? { status: "error" } : {}) });
    }
    return;
  }
  await writePlans(rows, jobs, ctx, { status: "ok" });
}

/**
 * A company's own careers page (no known job system): read schema.org JobPosting data from the page, or
 * from the job pages it links to. Only links not seen before are opened, so steady-state cost is tiny.
 * First poll: links are recorded as seen (baseline) and a few are opened to show current roles.
 */
async function pollCustomGroup(rows: CompanyRow[], ctx: RunCtx) {
  const pageUrl = rows[0].data.careersUrl;
  try {
    const html = await fetchHtml(pageUrl);
    const direct = jobsFromJsonLd(html, pageUrl);
    if (direct.length) return await writePlans(rows, direct, ctx, { status: "custom" });

    const links = jobLinks(html, pageUrl);
    if (!links.length) {
      for (const r of rows)
        ctx.writer.update(r.ref, {
          lastPolledAt: ctx.now,
          status: "custom",
          lastError: "No job postings readable on this page (it may load jobs with JavaScript). Try the company name or its job board link.",
        });
      return;
    }
    // Links any follower hasn't seen yet (followers of the same page share the fetch).
    const seenByAll = rows.map((r) => new Set(r.data.seenIds ?? []));
    const baseline = rows.every((r) => r.data.seenIds === null);
    const toOpen = (baseline ? links : links.filter((l) => seenByAll.some((s) => !s.has(l)))).slice(0, MAX_PAGE_FETCHES_PER_SITE);
    const jobs: NormalizedJob[] = [];
    await pool(toOpen, 4, async (link) => {
      try {
        const found = jobsFromJsonLd(await fetchHtml(link), link)[0];
        if (found) jobs.push({ ...found, externalId: link, url: link, applyUrl: found.applyUrl === link ? link : found.applyUrl });
      } catch (e) {
        logger.warn(`careers page ${link} failed: ${(e as Error).message}`);
      }
    });
    // Unopened links are marked seen only on the baseline (otherwise they're opened on later runs).
    await writePlans(rows, jobs, ctx, { status: "custom", seenExtra: baseline ? links : toOpen, jobCount: links.length });
  } catch (e) {
    const msg = (e as Error).message;
    for (const r of rows) ctx.writer.update(r.ref, { lastError: msg, lastPolledAt: ctx.now });
  }
}

function newWriter(): BulkWriter {
  const w = db.bulkWriter();
  // A job doc may already exist (e.g. the extension's "Check now" stored it first): that's fine.
  w.onWriteError((err) => {
    if (err.code === 6 /* ALREADY_EXISTS */) return false;
    logger.error("write failed", err.documentRef.path, err.message);
    return err.failedAttempts < 3;
  });
  return w;
}

/** Fit of each new job against the user's own Vault, with meaning-based similarity when available. */
async function fitsFor(uid: string, matches: Upsert[], user: FitUser): Promise<Record<string, QuickFit>> {
  try {
    const snap = await db.collection(`users/${uid}/vault`).get();
    const records = snap.docs.map((d) => ({ ...(d.data() as VaultRecord), id: d.id }));
    const recVecs = await recordEmbeddings(uid, records).catch(() => new Map<string, number[]>());
    const out: Record<string, QuickFit> = {};
    for (const m of matches.slice(0, 25)) {
      let semantic: Record<string, number> | undefined;
      if (recVecs.size) {
        const v = await postingEmbedding(m.job.feed, m.job).catch(() => null);
        if (v) semantic = Object.fromEntries([...recVecs].map(([id, rv]) => [id, cosine(v, rv)]));
      }
      out[m.id] = quickFit(m.job, records, user, { semantic });
    }
    return out;
  } catch (e) {
    logger.warn(`fit for ${uid} failed`, e);
    return {};
  }
}

async function sendEmails(ctx: RunCtx) {
  for (const [uid, matches] of ctx.newByUser) {
    const user = await ctx.getUser(uid);
    if (!user.notify || !user.email || !matches.length) continue;
    const fits = await fitsFor(uid, matches, user.fit);
    // Roles matched by title; keep only the ones that also fit well enough (and aren't blocked, e.g. no sponsorship).
    const worth = matches.filter((m) => passesMinMatch(fits[m.id], user.minMatch));
    if (!worth.length) {
      logger.info(`${matches.length} new job(s) for ${uid} below their ${user.minMatch}% minimum or blocked; not emailed`);
      continue;
    }
    worth.sort((a, b) => (fits[b.id]?.overallPct ?? 0) - (fits[a.id]?.overallPct ?? 0));
    const mail = buildNewJobsEmail(user.email, worth, ctx.now, DASHBOARD_URL.value(), fits);
    const batch = db.batch();
    // Trigger Email extension (firebase/firestore-send-email) watches this collection.
    batch.set(db.collection("mail").doc(), { ...mail, uid, createdAt: FieldValue.serverTimestamp() });
    for (const m of worth) batch.update(db.doc(`users/${uid}/jobs/${m.id}`), { notifiedAt: ctx.now });
    await batch.commit();
    logger.info(`emailed ${worth.length} new job(s) to user ${uid}`);
  }
}

async function runPoll(rows: CompanyRow[]) {
  const ctx: RunCtx = {
    now: Date.now(),
    getUser: userLoader(await defaultFilters()),
    writer: newWriter(),
    newByUser: new Map(),
    aiBudget: { left: MAX_AI_PER_RUN },
  };

  const resolved: CompanyRow[] = [];
  for (const r of rows) {
    if (r.data.status === "pending" || !r.data.ats) resolved.push(await resolvePending(r).catch(() => r));
    else resolved.push(r);
  }

  const feeds = new Map<string, CompanyRow[]>();
  const sites = new Map<string, CompanyRow[]>();
  for (const r of resolved) {
    if (!r.data.ats || r.data.status === "error") continue;
    if (r.data.ats.kind === "custom") {
      const key = r.data.careersUrl.toLowerCase();
      sites.set(key, [...(sites.get(key) ?? []), r]);
    } else if (hasFeed(r.data.ats)) {
      const key = feedOf(r.data);
      feeds.set(key, [...(feeds.get(key) ?? []), r]);
    }
  }

  await pool([...feeds.values()], FEED_CONCURRENCY, (g) => pollFeedGroup(g, ctx));
  await pool([...sites.values()], 4, (g) => pollCustomGroup(g, ctx));
  await ctx.writer.close();
  await sendEmails(ctx);
  return { feeds: feeds.size, sites: sites.size, companies: resolved.length, usersNotified: ctx.newByUser.size, aiCalls: MAX_AI_PER_RUN - ctx.aiBudget.left };
}

// ---------------- exported functions ----------------

export const pollRadar = onSchedule(
  { schedule: "every 2 minutes", region: REGION, timeoutSeconds: 115, memory: "512MiB", maxInstances: 1, retryCount: 0 },
  async () => {
    const snap = await db.collectionGroup("companies").get();
    const rows: CompanyRow[] = snap.docs.map((d) => ({ ref: d.ref, uid: d.ref.parent.parent!.id, data: d.data() as CompanyDoc }));
    const stats = await runPoll(rows);
    logger.info("radar poll done", stats);
  },
);

export const onCompanyAdded = onDocumentCreated(
  { document: "users/{uid}/companies/{companyId}", region: REGION, timeoutSeconds: 120, memory: "512MiB" },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const data = snap.data() as CompanyDoc;
    // The extension or web app may have already run a baseline client-side (feeds with browser access).
    if (data.seenIds !== null && data.status !== "pending" && data.ats?.kind !== "custom") return;
    await runPoll([{ ref: snap.ref, uid: event.params.uid, data }]);
  },
);
