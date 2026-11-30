/**
 * Dibs Cloud Functions
 *  - pollRadar         every 2 min: poll each shared feed that is due (once, however many users follow it),
 *                      fan genuinely new postings out to followers, email each user one fit summary.
 *                      A lease lock guarantees runs never overlap (no duplicate emails).
 *  - onCompanyAdded    link a user's new company to its shared feed and store their current matching roles.
 *  - onCompanyRemoved  drop the follow.
 *  - onUserDeleted     delete everything stored for a deleted account.
 *  - cleanup           daily: old mail queue docs, stale AI cache, feeds nobody follows.
 *  - unsubscribe       one-click unsubscribe from alert emails (served at /api/unsubscribe via Hosting).
 *
 * Only official sources are used: job systems' public APIs and companies' own careers pages.
 */
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onDocumentCreated, onDocumentDeleted } from "firebase-functions/v2/firestore";
import { HttpsError, onCall, onRequest } from "firebase-functions/v2/https";
import * as v1 from "firebase-functions/v1";
import { logger } from "firebase-functions";
import type { AutoApplyStatus, CompanyDoc } from "../../shared/src/index";
import { backfillFeeds, followCompany, MAX_AI_PER_RUN, pollDueFeeds, unfollowCompany, type RunCtx } from "./feeds";
import { sendEmails, sendTestAlert } from "./notify";
import { answerQuestions, nextJobs, reportResult, type FormQuestion } from "./autoapply";
import { checkUnsubscribeToken, defaultFilters, userLoader } from "./users";

initializeApp();
const db = getFirestore();
const REGION = "us-central1";
const LEASE_MS = 110_000;

async function newCtx(): Promise<RunCtx> {
  const writer = db.bulkWriter();
  // A job doc may already exist (e.g. the app's "Check now" stored it first): that's fine.
  writer.onWriteError((err) => {
    if (err.code === 6 /* ALREADY_EXISTS */) return false;
    logger.error("write failed", err.documentRef.path, err.message);
    return err.failedAttempts < 3;
  });
  return { now: Date.now(), getUser: userLoader(await defaultFilters()), writer, newByUser: new Map(), aiBudget: { left: MAX_AI_PER_RUN } };
}

/** Take the poller lease; returns false if another run holds it. */
async function acquireLease(now: number): Promise<{ ok: boolean; backfilled: boolean }> {
  const ref = db.doc("system/poller");
  return db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data() ?? {};
    if ((d.leaseUntil ?? 0) > now) return { ok: false, backfilled: !!d.backfilled };
    tx.set(ref, { leaseUntil: now + LEASE_MS }, { merge: true });
    return { ok: true, backfilled: !!d.backfilled };
  });
}

export const pollRadar = onSchedule(
  { schedule: "every 2 minutes", region: REGION, timeoutSeconds: 115, memory: "1GiB", maxInstances: 1, concurrency: 1, retryCount: 0 },
  async () => {
    const ctx = await newCtx();
    const lease = await acquireLease(ctx.now);
    if (!lease.ok) {
      logger.info("previous poll still running; skipping");
      return;
    }
    try {
      if (!lease.backfilled) {
        const n = await backfillFeeds(ctx);
        await db.doc("system/poller").set({ backfilled: true }, { merge: true });
        logger.info(`linked ${n} existing companies to shared feeds`);
      }
      const stats = await pollDueFeeds(ctx);
      await ctx.writer.close();
      const emails = await sendEmails(ctx);
      logger.info("radar poll done", { ...stats, usersWithNew: ctx.newByUser.size, emails, aiCalls: MAX_AI_PER_RUN - ctx.aiBudget.left });
    } finally {
      await db.doc("system/poller").set({ leaseUntil: 0, lastRunAt: ctx.now }, { merge: true });
    }
  },
);

export const onCompanyAdded = onDocumentCreated(
  { document: "users/{uid}/companies/{companyId}", region: REGION, timeoutSeconds: 120, memory: "512MiB" },
  async (event) => {
    if (!event.data) return;
    const ctx = await newCtx();
    await followCompany(event.params.uid, event.data.ref, event.data.data() as CompanyDoc, ctx);
    await ctx.writer.close();
  },
);

export const onCompanyRemoved = onDocumentDeleted({ document: "users/{uid}/companies/{companyId}", region: REGION }, async (event) => {
  if (event.data) await unfollowCompany(event.data.data() as CompanyDoc & { feedId?: string });
});

/** Account deleted (from Settings, or by an admin): delete everything stored for it. */
export const onUserDeleted = v1
  .region(REGION)
  .auth.user()
  .onDelete(async (user) => {
    await db.recursiveDelete(db.doc(`users/${user.uid}`));
    const mail = await db.collection("mail").where("uid", "==", user.uid).get();
    await Promise.all(mail.docs.map((d) => d.ref.delete()));
    logger.info(`deleted data for user ${user.uid}`);
  });

/** Daily housekeeping so storage doesn't grow forever. */
export const cleanup = onSchedule({ schedule: "every day 04:00", region: REGION, timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let n = 0;
  const deleteAll = async (q: FirebaseFirestore.Query) => {
    for (;;) {
      const snap = await q.limit(400).get();
      if (snap.empty) return;
      const b = db.batch();
      snap.docs.forEach((d) => b.delete(d.ref));
      await b.commit();
      n += snap.size;
      if (snap.size < 400) return;
    }
  };
  // Sent (or failed) alert emails older than 7 days.
  await deleteAll(db.collection("mail").where("createdAt", "<", new Date(now - 7 * 86_400_000)));
  // Users' matched jobs first seen more than 7 days ago (the radar only shows the last 2 days;
  // anything the user tracked was copied to their applications).
  await deleteAll(db.collectionGroup("jobs").where("firstSeenAt", "<", now - 7 * 86_400_000));
  // AI analyses/embeddings for postings older than 45 days.
  await deleteAll(db.collection("postingCache").where("at", "<", now - 45 * 86_400_000));
  // Feeds nobody follows any more.
  const orphans = await db.collection("feeds").where("followers", "<=", 0).get();
  for (const d of orphans.docs) {
    await db.recursiveDelete(d.ref);
    n++;
  }
  logger.info(`cleanup removed ${n} documents`);
});

/** "Send me a test alert" from the Profile page (signed-in users only). */
export const testAlert = onCall({ region: REGION, timeoutSeconds: 60 }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  try {
    return await sendTestAlert(req.auth.uid, userLoader(await defaultFilters()));
  } catch (e) {
    throw new HttpsError("failed-precondition", (e as Error).message);
  }
});

/** Auto-apply (called by the Chrome extension, signed in as the user). */
export const autoApplyNext = onCall({ region: REGION, timeoutSeconds: 120, memory: "1GiB" }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  return nextJobs(req.auth.uid);
});

export const autoApplyAnswer = onCall({ region: REGION, timeoutSeconds: 120 }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const { jobId, questions } = (req.data ?? {}) as { jobId?: string; questions?: FormQuestion[] };
  if (typeof jobId !== "string" || !Array.isArray(questions)) throw new HttpsError("invalid-argument", "jobId and questions are required.");
  const clean = questions.slice(0, 25).map((q) => ({
    label: String(q?.label ?? "").slice(0, 500),
    kind: String(q?.kind ?? "text").slice(0, 20),
    options: Array.isArray(q?.options) ? q.options.slice(0, 40).map((o) => String(o).slice(0, 200)) : [],
    required: !!q?.required,
  }));
  return { answers: await answerQuestions(req.auth.uid, jobId, clean) };
});

export const autoApplyReport = onCall({ region: REGION }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const { jobId, status, reason, aiAnswers } = (req.data ?? {}) as { jobId?: string; status?: string; reason?: string; aiAnswers?: Record<string, string> };
  if (typeof jobId !== "string" || !["applied", "needs_you", "failed", "skipped"].includes(String(status))) throw new HttpsError("invalid-argument", "Bad report.");
  await reportResult(req.auth.uid, jobId, status as AutoApplyStatus, String(reason ?? ""), aiAnswers && typeof aiAnswers === "object" ? aiAnswers : {});
  return { ok: true };
});

/** One-click unsubscribe (GET from the email link, POST from mail apps' List-Unsubscribe button). */
export const unsubscribe = onRequest({ region: REGION, cors: false }, async (req, res) => {
  const uid = String(req.query.u ?? "");
  const token = String(req.query.t ?? "");
  const ok = await checkUnsubscribeToken(uid, token).catch(() => false);
  if (ok) await db.doc(`users/${uid}`).set({ notify: false }, { merge: true });
  res
    .status(ok ? 200 : 400)
    .type("html")
    .send(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dibs</title>` +
        `<body style="font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 16px;line-height:1.5">` +
        (ok
          ? `<h1 style="font-size:20px">You're unsubscribed</h1><p>Dibs won't email you job alerts. You can turn them back on in your profile.</p>`
          : `<h1 style="font-size:20px">This link isn't valid</h1><p>Turn alerts off in Dibs under Profile → Email alerts.</p>`) +
        `</body>`,
    );
});
