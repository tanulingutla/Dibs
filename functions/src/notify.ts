/** Alert emails: fit against the user's own Vault, one email per user per run, with one-click unsubscribe. */
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { defineString } from "firebase-functions/params";
import { buildNewJobsEmail, passesMinMatch, quickFit, type FitUser, type QuickFit, type VaultRecord } from "../../shared/src/index";
import { cosine, postingEmbedding, recordEmbeddings } from "./ai";
import type { RunCtx, Upsert } from "./feeds";
import { unsubscribeToken } from "./users";

export const DASHBOARD_URL = defineString("DASHBOARD_URL", { default: "http://localhost:5173", description: "Hosted dashboard URL used in email links" });
const db = () => getFirestore();
/** Most jobs listed in one email; the rest are on the radar. */
const MAX_JOBS_PER_EMAIL = 15;

async function fitsFor(uid: string, matches: Upsert[], user: FitUser): Promise<Record<string, QuickFit>> {
  try {
    const snap = await db().collection(`users/${uid}/vault`).get();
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

/**
 * "Send me a test alert": the same email a real alert would be, built from up to 3 jobs already on the
 * user's radar, sent to their verified address. Limited to once per 10 minutes per user.
 */
export async function sendTestAlert(uid: string, getUser: RunCtx["getUser"]): Promise<{ sentTo: string; jobs: number }> {
  const user = await getUser(uid);
  if (!user.email) throw new Error("Your account has no verified email address.");
  const stateRef = db().doc(`users/${uid}/private/alerts`);
  const last = ((await stateRef.get()).data()?.lastTestAt as number | undefined) ?? 0;
  if (Date.now() - last < 10 * 60_000) throw new Error("You can send one test alert every 10 minutes.");
  const snap = await db().collection(`users/${uid}/jobs`).where("dismissed", "==", false).orderBy("firstSeenAt", "desc").limit(3).get();
  if (snap.empty) throw new Error("Add a company first, so there's a job on your radar to put in the test alert.");
  const jobs: Upsert[] = snap.docs.map((d) => ({ id: d.id, job: d.data() as Upsert["job"] }));
  const fits = await fitsFor(uid, jobs, user.fit);
  const base = DASHBOARD_URL.value().replace(/\/$/, "");
  const token = await unsubscribeToken(uid);
  const unsubscribeUrl = `${base}/api/unsubscribe?u=${encodeURIComponent(uid)}&t=${encodeURIComponent(token)}`;
  const mail = buildNewJobsEmail(user.email, jobs, Date.now(), base, fits, { unsubscribeUrl, test: true });
  await db().collection("mail").add({
    ...mail,
    message: { ...mail.message, headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } },
    uid,
    test: true,
    createdAt: FieldValue.serverTimestamp(),
  });
  await stateRef.set({ lastTestAt: Date.now() }, { merge: true });
  return { sentTo: user.email, jobs: jobs.length };
}

export async function sendEmails(ctx: RunCtx): Promise<number> {
  let sent = 0;
  const base = DASHBOARD_URL.value().replace(/\/$/, "");
  for (const [uid, matches] of ctx.newByUser) {
    const user = await ctx.getUser(uid);
    if (!user.notify || !user.email || !matches.length) continue;
    const fits = await fitsFor(uid, matches, user.fit);
    // Matched by title; keep the ones that also fit well enough (and aren't blocked, e.g. no sponsorship).
    const worth = matches.filter((m) => passesMinMatch(fits[m.id], user.minMatch));
    if (!worth.length) continue;
    worth.sort((a, b) => (fits[b.id]?.overallPct ?? 0) - (fits[a.id]?.overallPct ?? 0));
    const listed = worth.slice(0, MAX_JOBS_PER_EMAIL);
    const token = await unsubscribeToken(uid);
    const unsubscribeUrl = `${base}/api/unsubscribe?u=${encodeURIComponent(uid)}&t=${encodeURIComponent(token)}`;
    const mail = buildNewJobsEmail(user.email, listed, ctx.now, base, fits, { unsubscribeUrl, more: worth.length - listed.length });
    const batch = db().batch();
    // Trigger Email extension (firebase/firestore-send-email) watches this collection.
    batch.set(db().collection("mail").doc(), {
      ...mail,
      message: { ...mail.message, headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } },
      uid,
      createdAt: FieldValue.serverTimestamp(),
    });
    for (const m of worth) batch.update(db().doc(`users/${uid}/jobs/${m.id}`), { notifiedAt: ctx.now });
    await batch.commit();
    sent++;
  }
  return sent;
}
