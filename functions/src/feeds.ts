/**
 * Shared feeds: one document per job board / careers page, no matter how many users follow it.
 *
 *   feeds/{feedId}                 public metadata (users' radar reads lastPolledAt / errors)
 *   feeds/{feedId}/state/seen      server-only: posting ids already seen on this board
 *   users/{uid}/companies/{id}     a user's follow, with feedId pointing at the shared feed
 *
 * Each 2-minute run polls only feeds that are due, once each. Per-user work (filters, fit, emails)
 * happens only when a board has a genuinely new posting, so cost grows with boards and new postings,
 * not with users x companies.
 */
import { createHash } from "node:crypto";
import { FieldValue, getFirestore, type BulkWriter, type DocumentReference } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import {
  analyzePosting,
  backoffMinutes,
  companyNameFromRef,
  diffFeed,
  isFresh,
  isGone,
  MAX_POSTING_AGE_MS,
  detectFromHtml,
  detectFromUrl,
  feedKey,
  fetchFeed,
  hasFeed,
  jobDocId,
  jobLinks,
  jobsFromJsonLd,
  matchesFilters,
  parseSmartrecruitersDetail,
  planPoll,
  smartrecruitersDetailUrl,
  type AtsRef,
  type CompanyDoc,
  type JobDoc,
  type NormalizedJob,
} from "../../shared/src/index";
import { analyzeWithAI } from "./ai";
import { fetchHtml, fetchJson, HttpError, pool } from "./http";
import type { GetUser } from "./users";

const db = () => getFirestore();

/** Polling cadence and per-run budgets (keep a run well inside its time limit and cost predictable). */
export const POLL_EVERY_MS = 2 * 60_000;
const MAX_FEEDS_PER_RUN = 400;
const FEED_CONCURRENCY = 10;
const MAX_AI_PER_RUN = 40;
const MAX_DETAIL_FETCHES_PER_FEED = 20;
const MAX_PAGE_FETCHES_PER_SITE = 15;
/** Abuse guard: a single account can't make the poller watch thousands of boards. */
export const MAX_COMPANIES_PER_USER = 150;

export interface FeedDoc {
  key: string;
  ats: AtsRef;
  careersUrl: string;
  name: string;
  followers: number;
  jobCount: number;
  lastPolledAt: number | null;
  nextPollAt: number;
  failures: number;
  lastError: string | null;
  createdAt: number;
}

export const feedIdFor = (key: string) => createHash("sha1").update(key.toLowerCase()).digest("hex").slice(0, 32);
const keyFor = (ats: AtsRef, careersUrl: string) => (ats.kind === "custom" ? `custom:${careersUrl.toLowerCase()}` : feedKey(ats));
const seenRef = (feedId: string) => db().doc(`feeds/${feedId}/state/seen`);

export type Upsert = { id: string; job: JobDoc };
export interface RunCtx {
  now: number;
  getUser: GetUser;
  writer: BulkWriter;
  /** New postings per user, gathered across all feeds in this run (one email per user). */
  newByUser: Map<string, Upsert[]>;
  aiBudget: { left: number };
}

// ---------------- fetching a board ----------------

/** Current postings on a board. For careers pages, only links not in `seen` are opened. */
async function currentJobs(ats: AtsRef, careersUrl: string, seen: Set<string> | null): Promise<{ jobs: NormalizedJob[]; extraSeen: string[]; count: number }> {
  if (ats.kind !== "custom") {
    const jobs = await fetchFeed(ats, fetchJson, Date.now());
    return { jobs, extraSeen: [], count: jobs.length };
  }
  const html = await fetchHtml(careersUrl);
  const direct = jobsFromJsonLd(html, careersUrl);
  if (direct.length) return { jobs: direct, extraSeen: [], count: direct.length };
  const links = jobLinks(html, careersUrl);
  if (!links.length) throw new Error("No job postings readable on this page (it may load jobs with JavaScript). Try the company name or its job board link.");
  // First look (seen === null): open a few to show current roles, mark every link as seen.
  const toOpen = (seen ? links.filter((l) => !seen.has(l)) : links).slice(0, MAX_PAGE_FETCHES_PER_SITE);
  const jobs: NormalizedJob[] = [];
  await pool(toOpen, 4, async (link) => {
    try {
      const found = jobsFromJsonLd(await fetchHtml(link), link)[0];
      if (found) jobs.push({ ...found, externalId: link, url: link, applyUrl: found.applyUrl || link });
    } catch (e) {
      logger.warn(`careers page ${link} failed: ${(e as Error).message}`);
    }
  });
  return { jobs, extraSeen: seen ? toOpen : links, count: links.length };
}

/** Fill in descriptions the list API lacks, then read genuinely new postings with AI (cached per posting). */
async function enrich(feedKeyStr: string, ats: AtsRef, jobs: NormalizedJob[], ctx: RunCtx, useAI: boolean): Promise<Map<string, JobDoc["analysis"]>> {
  if (ats.kind === "smartrecruiters") {
    await pool(jobs.filter((j) => !j.description).slice(0, MAX_DETAIL_FETCHES_PER_FEED), 5, async (j) => {
      try {
        j.description = parseSmartrecruitersDetail(await fetchJson({ url: smartrecruitersDetailUrl(ats, j.externalId), method: "GET" }));
      } catch (e) {
        logger.warn(`SmartRecruiters detail ${j.externalId} failed: ${(e as Error).message}`);
      }
    });
  }
  const out = new Map<string, JobDoc["analysis"]>(jobs.map((j) => [j.externalId, analyzePosting(j)]));
  if (useAI) {
    await pool(jobs.filter((j) => j.description), 6, async (j) => {
      if (ctx.aiBudget.left <= 0) return;
      ctx.aiBudget.left--;
      const ai = await analyzeWithAI(feedKeyStr, j);
      if (ai) out.set(j.externalId, ai);
    });
  }
  return out;
}

// ---------------- registering follows ----------------

/** Resolve a company whose job system isn't known yet by scanning its careers page for an embedded board. */
async function resolveAts(c: CompanyDoc): Promise<{ ats: AtsRef; error: string | null }> {
  let ats: AtsRef | null = c.ats && c.ats.kind !== "custom" ? c.ats : detectFromUrl(c.careersUrl);
  let error: string | null = null;
  if (!ats) {
    try {
      ats = detectFromHtml(await fetchHtml(c.careersUrl));
    } catch (e) {
      error = (e as Error).message;
    }
  }
  return { ats: ats && hasFeed(ats) ? ats : { kind: "custom", token: c.careersUrl }, error };
}

/**
 * A user added a company: enforce the per-user limit, resolve its board, link it to the shared feed
 * (creating the feed if new), and store the user's current matching roles (no email for these).
 */
export async function followCompany(uid: string, ref: DocumentReference, c: CompanyDoc, ctx: RunCtx): Promise<void> {
  const count = (await db().collection(`users/${uid}/companies`).count().get()).data().count;
  if (count > MAX_COMPANIES_PER_USER) {
    await ref.update({ status: "error", lastError: `Limit reached: up to ${MAX_COMPANIES_PER_USER} companies per account.` });
    return;
  }
  const { ats, error } = await resolveAts(c);
  const key = keyFor(ats, c.careersUrl);
  const feedId = feedIdFor(key);
  const name = !c.name || c.name === "Pending" ? companyNameFromRef(ats) : c.name;
  const feedRef = db().doc(`feeds/${feedId}`);
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(feedRef);
    if (snap.exists) tx.update(feedRef, { followers: FieldValue.increment(1) });
    else {
      const feed: FeedDoc = { key, ats, careersUrl: c.careersUrl, name, followers: 1, jobCount: 0, lastPolledAt: null, nextPollAt: ctx.now, failures: 0, lastError: null, createdAt: ctx.now };
      tx.set(feedRef, feed);
    }
  });
  await ref.update({ ats, name, feedId, status: ats.kind === "custom" ? "custom" : "ok", lastError: error });

  // This user's baseline: current matching roles, shown on their radar right away.
  if (c.seenIds !== null && c.ats?.kind !== "custom") return; // the app already stored them client-side
  const user = await ctx.getUser(uid);
  try {
    const { jobs, count } = await currentJobs(ats, c.careersUrl, null);
    const plan = planPoll(ref.id, { ...c, ats, name }, jobs, user.filters, ctx.now, { maxAgeMs: MAX_POSTING_AGE_MS });
    const analyses = await enrich(key, ats, plan.upserts.map((u) => u.job), ctx, false);
    for (const u of plan.upserts) ctx.writer.create(db().doc(`users/${uid}/jobs/${u.id}`), { ...u.job, analysis: analyses.get(u.job.externalId) ?? u.job.analysis });
    ctx.writer.update(ref, { seenIds: plan.seenIds, jobCount: count, lastPolledAt: ctx.now, lastError: null });
  } catch (e) {
    ctx.writer.update(ref, { lastError: (e as Error).message, lastPolledAt: ctx.now });
  }
}

/** A user removed a company: drop their follow; the cleanup job deletes feeds nobody follows. */
export async function unfollowCompany(c: CompanyDoc & { feedId?: string }): Promise<void> {
  if (!c.feedId) return;
  await db().doc(`feeds/${c.feedId}`).update({ followers: FieldValue.increment(-1) }).catch(() => undefined);
}

// ---------------- the scheduled poll ----------------

/** Poll every due feed once; fan new postings out to the users who follow that board. */
export async function pollDueFeeds(ctx: RunCtx): Promise<{ feeds: number; withNew: number }> {
  const due = await db().collection("feeds").where("nextPollAt", "<=", ctx.now).orderBy("nextPollAt").limit(MAX_FEEDS_PER_RUN).get();
  let withNew = 0;
  await pool(due.docs, FEED_CONCURRENCY, async (d) => {
    const feed = d.data() as FeedDoc;
    if (feed.followers <= 0) return;
    if (await pollFeed(d.id, feed, ctx)) withNew++;
  });
  return { feeds: due.size, withNew };
}

async function pollFeed(feedId: string, feed: FeedDoc, ctx: RunCtx): Promise<boolean> {
  const ref = db().doc(`feeds/${feedId}`);
  const seenDoc = await seenRef(feedId).get();
  const seenList = seenDoc.exists ? ((seenDoc.data()!.ids as string[]) ?? []) : null;
  const seen = seenList ? new Set(seenList) : null;

  let result;
  try {
    result = await currentJobs(feed.ats, feed.careersUrl, seen);
  } catch (e) {
    const failures = (feed.failures ?? 0) + 1;
    // Back off on errors (2, 4, 8 ... up to 60 min) so a broken board doesn't cost every run.
    const wait = backoffMinutes(failures) * 60_000;
    const gone = isGone(e instanceof HttpError ? e.status : null, failures);
    ctx.writer.update(ref, { failures, lastError: gone ? "This job board no longer exists." : (e as Error).message, lastPolledAt: ctx.now, nextPollAt: ctx.now + (gone ? 24 * 3_600_000 : wait) });
    return false;
  }

  const diff = diffFeed(seenList, result.jobs, result.extraSeen);
  const nextSeen = diff.nextSeen;
  // Only postings from the last 2 days count as news (old postings re-published or newly listed don't).
  const fresh = diff.fresh.filter((j) => isFresh(j.postedAt, ctx.now, MAX_POSTING_AGE_MS, true));
  ctx.writer.set(seenRef(feedId), { ids: nextSeen, at: ctx.now });
  ctx.writer.update(ref, { lastPolledAt: ctx.now, nextPollAt: ctx.now + POLL_EVERY_MS, failures: 0, lastError: null, jobCount: result.count });
  if (!fresh.length) return false;

  // New postings: read them once (shared by all followers), then match per user.
  const analyses = await enrich(feed.key, feed.ats, fresh, ctx, true);
  const followers = await db().collectionGroup("companies").where("feedId", "==", feedId).get();
  for (const f of followers.docs) {
    const uid = f.ref.parent.parent!.id;
    const company = f.data() as CompanyDoc;
    const user = await ctx.getUser(uid);
    const mine: Upsert[] = [];
    for (const j of fresh) {
      if (!matchesFilters(j, user.filters)) continue;
      const id = jobDocId(feed.key, j.externalId);
      const job: JobDoc = {
        ...j,
        companyId: f.id,
        company: company.name || feed.name,
        feed: feed.key,
        source: "feed",
        isNew: true,
        firstSeenAt: ctx.now,
        notifiedAt: null,
        dismissed: false,
        analysis: analyses.get(j.externalId) ?? null,
      };
      ctx.writer.create(db().doc(`users/${uid}/jobs/${id}`), job);
      mine.push({ id, job });
    }
    ctx.writer.update(f.ref, { lastPolledAt: ctx.now, jobCount: result.count });
    if (mine.length) ctx.newByUser.set(uid, [...(ctx.newByUser.get(uid) ?? []), ...mine]);
  }
  return true;
}

/** One-time migration: link companies created before shared feeds existed. */
export async function backfillFeeds(ctx: RunCtx): Promise<number> {
  const all = await db().collectionGroup("companies").get();
  let n = 0;
  for (const d of all.docs) {
    const c = d.data() as CompanyDoc & { feedId?: string };
    if (c.feedId || c.status === "error") continue;
    await followCompany(d.ref.parent.parent!.id, d.ref, { ...c, seenIds: c.seenIds ?? [] }, ctx).catch((e) => logger.warn(`backfill ${d.ref.path}: ${(e as Error).message}`));
    n++;
  }
  return n;
}

export { MAX_AI_PER_RUN };
