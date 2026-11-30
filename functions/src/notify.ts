/**
 * Alert emails: fit against the user's own Experience, a one-page resume PDF per role built word for word
 * from that Experience, gaps, one email per user per run, and one-click unsubscribe.
 */
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { defineString } from "firebase-functions/params";
import {
  buildAutoResume,
  buildNewJobsEmail,
  normalizeStyle,
  passesMinMatch,
  quickFit,
  type FitUser,
  type QuickFit,
  type ResumeContact,
  type VaultRecord,
} from "../../shared/src/index";
import { cosine, postingEmbedding, recordEmbeddings } from "./ai";
import type { RunCtx, Upsert } from "./feeds";
import { renderResume } from "./pdf";
import { unsubscribeToken, type UserCtx } from "./users";

export const DASHBOARD_URL = defineString("DASHBOARD_URL", { default: "http://localhost:5173", description: "Hosted dashboard URL used in email links" });
const db = () => getFirestore();
/** Most jobs listed in one email; the rest are on the Jobs page. */
const MAX_JOBS_PER_EMAIL = 15;
/** Resume PDFs attached per email (one per role, best fits first). */
const MAX_RESUMES_PER_EMAIL = 5;

export interface FitResult {
  fits: Record<string, QuickFit>;
  records: VaultRecord[];
}

export async function fitsFor(uid: string, matches: Upsert[], user: FitUser): Promise<FitResult> {
  try {
    const snap = await db().collection(`users/${uid}/vault`).get();
    const records = snap.docs.map((d) => ({ ...(d.data() as VaultRecord), id: d.id }));
    const recVecs = await recordEmbeddings(uid, records).catch(() => new Map<string, number[]>());
    const fits: Record<string, QuickFit> = {};
    for (const m of matches.slice(0, 25)) {
      let semantic: Record<string, number> | undefined;
      if (recVecs.size) {
        const v = await postingEmbedding(m.job.feed, m.job).catch(() => null);
        if (v) semantic = Object.fromEntries([...recVecs].map(([id, rv]) => [id, cosine(v, rv)]));
      }
      fits[m.id] = quickFit(m.job, records, user, { semantic });
    }
    return { fits, records };
  } catch (e) {
    logger.warn(`fit for ${uid} failed`, e);
    return { fits: {}, records: [] };
  }
}

/** Name and contact line for the resume: the resume header from Experience, else the account details. */
export async function contactFor(uid: string, user: UserCtx): Promise<ResumeContact> {
  const d = (await db().doc(`users/${uid}`).get()).data() ?? {};
  const h = (d.resumeHeader ?? {}) as Partial<ResumeContact>;
  const name = h.name?.trim() || [d.firstName, d.lastName].filter(Boolean).join(" ") || (d.displayName as string) || "";
  return { name, email: h.email?.trim() || user.email || "", phone: h.phone || undefined, location: h.location || undefined, links: h.links ?? [] };
}

const safe = (s: string) => s.replace(/[^\w .()-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);

/** A resume PDF for each of the best-fitting roles (only when the user has Experience entries). */
export async function resumesFor(uid: string, user: UserCtx, jobs: Upsert[], fit: FitResult) {
  const attachments: { filename: string; content: string; encoding: "base64"; contentType: string }[] = [];
  const names: Record<string, string> = {};
  if (!fit.records.length) return { attachments, names };
  const contact = await contactFor(uid, user);
  const style = normalizeStyle((await db().doc(`users/${uid}`).get()).data()?.resumeStyle);
  for (const m of jobs.slice(0, MAX_RESUMES_PER_EMAIL)) {
    const f = fit.fits[m.id];
    if (!f) continue;
    try {
      // Start generous and step down until the real layout fits one page: a full page, nothing cut off.
      let pdf: Buffer | null = null;
      let resume = buildAutoResume({ title: m.job.title, company: m.job.company }, f, fit.records, contact, style, 1.8);
      if (!resume.experience.length && !resume.projects.length) continue;
      for (let scale = 1.8; scale >= 0.6; scale -= 0.1) {
        resume = buildAutoResume({ title: m.job.title, company: m.job.company }, f, fit.records, contact, style, scale);
        const out = await renderResume(resume);
        pdf = out.pdf;
        if (!out.overflow) break;
      }
      if (!pdf) continue;
      const filename = `Resume - ${safe(m.job.company)} - ${safe(m.job.title)}.pdf`;
      attachments.push({ filename, content: pdf.toString("base64"), encoding: "base64", contentType: "application/pdf" });
      names[m.id] = filename;
    } catch (e) {
      logger.warn(`resume for ${uid}/${m.id} failed`, e);
    }
  }
  return { attachments, names };
}

async function queueMail(uid: string, user: UserCtx, jobs: Upsert[], now: number, opts: { more?: number; test?: boolean }, known?: FitResult) {
  const base = DASHBOARD_URL.value().replace(/\/$/, "");
  const fit = known ?? (await fitsFor(uid, jobs, user.fit));
  const token = await unsubscribeToken(uid);
  const unsubscribeUrl = `${base}/api/unsubscribe?u=${encodeURIComponent(uid)}&t=${encodeURIComponent(token)}`;
  const { attachments, names } = await resumesFor(uid, user, jobs, fit);
  const mail = buildNewJobsEmail(user.email!, jobs, now, base, fit.fits, { unsubscribeUrl, more: opts.more, test: opts.test, resumes: names });
  await db().collection("mail").add({
    ...mail,
    message: {
      ...mail.message,
      ...(attachments.length ? { attachments } : {}),
      headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    },
    uid,
    ...(opts.test ? { test: true } : {}),
    createdAt: FieldValue.serverTimestamp(),
  });
  return attachments.length;
}

/**
 * "Send me a test alert": the same email a real alert would be, built from up to 3 jobs already on the
 * user's Jobs page, sent to their verified address. Limited to once per 10 minutes per user.
 */
export async function sendTestAlert(uid: string, getUser: RunCtx["getUser"]): Promise<{ sentTo: string; jobs: number; resumes: number }> {
  const user = await getUser(uid);
  if (!user.email) throw new Error("Confirm your email address first (check your inbox for the link).");
  const stateRef = db().doc(`users/${uid}/private/alerts`);
  const last = ((await stateRef.get()).data()?.lastTestAt as number | undefined) ?? 0;
  if (Date.now() - last < 10 * 60_000) throw new Error("You can send one test alert every 10 minutes.");
  const snap = await db().collection(`users/${uid}/jobs`).where("dismissed", "==", false).orderBy("firstSeenAt", "desc").limit(3).get();
  if (snap.empty) throw new Error("Add a company first, so there's a job on your Jobs page to put in the test alert.");
  const jobs: Upsert[] = snap.docs.map((d) => ({ id: d.id, job: d.data() as Upsert["job"] }));
  const resumes = await queueMail(uid, user, jobs, Date.now(), { test: true });
  await stateRef.set({ lastTestAt: Date.now() }, { merge: true });
  return { sentTo: user.email, jobs: jobs.length, resumes };
}

export async function sendEmails(ctx: RunCtx): Promise<number> {
  let sent = 0;
  for (const [uid, matches] of ctx.newByUser) {
    const user = await ctx.getUser(uid);
    if (!user.notify || !user.email || !matches.length) continue;
    const fitResult = await fitsFor(uid, matches, user.fit);
    const { fits } = fitResult;
    // Matched by title; keep the ones that also fit well enough (and aren't blocked, e.g. no sponsorship).
    const worth = matches.filter((m) => passesMinMatch(fits[m.id], user.minMatch));
    if (!worth.length) continue;
    worth.sort((a, b) => (fits[b.id]?.overallPct ?? 0) - (fits[a.id]?.overallPct ?? 0));
    const listed = worth.slice(0, MAX_JOBS_PER_EMAIL);
    await queueMail(uid, user, listed, ctx.now, { more: worth.length - listed.length }, fitResult);
    const batch = db().batch();
    for (const m of worth) batch.update(db().doc(`users/${uid}/jobs/${m.id}`), { notifiedAt: ctx.now });
    await batch.commit();
    sent++;
  }
  return sent;
}
