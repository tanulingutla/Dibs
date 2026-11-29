/**
 * Earlybird Cloud Functions
 *  - pollRadar:        every 2 minutes, fetch each followed company's PUBLIC ATS feed once,
 *                      diff against seen job ids, store new matches, and email the user via
 *                      the Trigger Email extension ("mail" collection).
 *  - onCompanyAdded:   when a user adds a company, detect its ATS (if needed) and run the
 *                      baseline poll immediately, so the Radar fills in within seconds.
 *
 * Only official sources are used: the ATS's public job-board API and the company's own careers page.
 */
import { initializeApp } from "firebase-admin/app";
import { BulkWriter, FieldValue, getFirestore, type DocumentReference } from "firebase-admin/firestore";
import { getRemoteConfig } from "firebase-admin/remote-config";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { defineString } from "firebase-functions/params";
import { logger } from "firebase-functions";
import {
  buildNewJobsEmail,
  companyNameFromRef,
  detectFromHtml,
  detectFromUrl,
  feedOf,
  fetchFeed,
  hasFeed,
  parseList,
  passesMinMatch,
  planPoll,
  quickFit,
  type AtsRef,
  type CompanyDoc,
  type FetchJson,
  type JobDoc,
  type QuickFit,
  type RadarFilters,
  type VaultRecord,
} from "../../shared/src/index";

initializeApp();
const db = getFirestore();

const DASHBOARD_URL = defineString("DASHBOARD_URL", { default: "http://localhost:5173", description: "Hosted dashboard URL used in email links" });
const REGION = "us-central1";
const UA = "EarlybirdJobRadar/0.1 (job alerts; polls public job-board APIs every 2 min)";
const FEED_CONCURRENCY = 8;

// ---------------- helpers ----------------

class HttpError extends Error {
  constructor(public status: number, url: string) {
    super(`HTTP ${status} from ${new URL(url).host}`);
  }
}

const fetchJson: FetchJson = async (req) => {
  const res = await fetch(req.url, {
    method: req.method,
    body: req.body,
    headers: { "User-Agent": UA, Accept: "application/json", ...(req.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new HttpError(res.status, req.url);
  return res.json();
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
  /** Skills the user listed on their profile (for "unproven" vs "missing" in emails). */
  skills: string[];
  /** Only email jobs where the Vault shows at least this % of the posting's skills. */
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
          return {
            email: (d.notifyEmail as string) || (d.email as string) || null,
            notify: d.notify !== false,
            skills: Array.isArray(d.profile?.skills) ? (d.profile.skills as string[]) : [],
            minMatch: typeof d.profile?.minMatch === "number" ? (d.profile.minMatch as number) : 0,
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

/** Resolve a company whose ATS isn't known yet by scanning its careers page for an embedded board. */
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
    lastError: status === "custom" ? (error ?? "No public job feed found; use AI scan in the extension") : null,
    ...(ats && (!c.name || c.name === "Pending") ? { name: companyNameFromRef(ats) } : {}),
  };
  await row.ref.update(update);
  return { ...row, data: { ...c, ...update } };
}

type NewByUser = Map<string, { id: string; job: JobDoc }[]>;

/** Fetch one feed, then plan + write for every user following it. */
async function pollFeedGroup(rows: CompanyRow[], getUser: ReturnType<typeof userLoader>, writer: BulkWriter, newByUser: NewByUser, now: number) {
  const ats = rows[0].data.ats!;
  let jobs;
  try {
    jobs = await fetchFeed(ats, fetchJson, now);
  } catch (e) {
    const msg = (e as Error).message;
    logger.warn(`feed ${feedOf(rows[0].data)} failed: ${msg}`);
    for (const r of rows) {
      writer.update(r.ref, { lastError: msg, lastPolledAt: now, ...(e instanceof HttpError && e.status === 404 ? { status: "error" } : {}) });
    }
    return;
  }

  for (const r of rows) {
    const user = await getUser(r.uid);
    const plan = planPoll(r.ref.id, r.data, jobs, user.filters, now);
    writer.update(r.ref, { seenIds: plan.seenIds, jobCount: plan.jobCount, lastPolledAt: now, lastError: null, status: "ok" });
    for (const u of plan.upserts) writer.create(db.doc(`users/${r.uid}/jobs/${u.id}`), u.job);
    if (plan.newMatches.length) newByUser.set(r.uid, [...(newByUser.get(r.uid) ?? []), ...plan.newMatches]);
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

/** Which of the user's own Vault records fit each new job, and what's missing (deterministic, no AI). */
async function fitsFor(uid: string, matches: { id: string; job: JobDoc }[], skills: string[]): Promise<Record<string, QuickFit>> {
  try {
    const snap = await db.collection(`users/${uid}/vault`).get();
    const records = snap.docs.map((d) => ({ ...(d.data() as VaultRecord), id: d.id }));
    return Object.fromEntries(matches.map((m) => [m.id, quickFit(m.job, records, skills)]));
  } catch (e) {
    logger.warn(`fit for ${uid} failed`, e);
    return {};
  }
}

async function sendEmails(newByUser: NewByUser, getUser: ReturnType<typeof userLoader>, now: number) {
  for (const [uid, matches] of newByUser) {
    const user = await getUser(uid);
    if (!user.notify || !user.email || !matches.length) continue;
    const fits = await fitsFor(uid, matches, user.skills);
    // Roles matched by title; now keep only the ones that also fit the user's skills well enough.
    const worth = matches.filter((m) => passesMinMatch(fits[m.id], user.minMatch));
    if (!worth.length) {
      logger.info(`${matches.length} new job(s) for ${uid} below their ${user.minMatch}% minimum match; not emailed`);
      continue;
    }
    const mail = buildNewJobsEmail(user.email, worth, now, DASHBOARD_URL.value(), fits);
    const batch = db.batch();
    // Trigger Email extension (firebase/firestore-send-email) watches this collection.
    batch.set(db.collection("mail").doc(), { ...mail, uid, createdAt: FieldValue.serverTimestamp() });
    for (const m of worth) batch.update(db.doc(`users/${uid}/jobs/${m.id}`), { notifiedAt: now });
    await batch.commit();
    logger.info(`emailed ${worth.length} new job(s) to user ${uid}`);
  }
}

async function runPoll(rows: CompanyRow[]) {
  const now = Date.now();
  const getUser = userLoader(await defaultFilters());

  const resolved: CompanyRow[] = [];
  for (const r of rows) {
    if (r.data.status === "pending" || !r.data.ats) resolved.push(await resolvePending(r).catch(() => r));
    else resolved.push(r);
  }

  const groups = new Map<string, CompanyRow[]>();
  for (const r of resolved) {
    if (!r.data.ats || !hasFeed(r.data.ats) || r.data.status === "error") continue;
    const key = feedOf(r.data);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const writer = newWriter();
  const newByUser: NewByUser = new Map();
  await pool([...groups.values()], FEED_CONCURRENCY, (g) => pollFeedGroup(g, getUser, writer, newByUser, now));
  await writer.close();
  await sendEmails(newByUser, getUser, now);
  return { feeds: groups.size, companies: resolved.length, usersNotified: newByUser.size };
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

export const onCompanyAdded = onDocumentCreated({ document: "users/{uid}/companies/{companyId}", region: REGION }, async (event) => {
  const snap = event.data;
  if (!snap) return;
  const data = snap.data() as CompanyDoc;
  // The extension may have already run a baseline client-side.
  if (data.seenIds !== null && data.status !== "pending") return;
  await runPoll([{ ref: snap.ref, uid: event.params.uid, data }]);
});
