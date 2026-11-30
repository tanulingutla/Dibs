/**
 * Auto-apply (server side). The Chrome extension does the clicking in the user's own browser; the
 * server decides which jobs are due, builds a tailored resume PDF for each, answers unusual questions
 * from the user's own Experience (or says it can't), and records results in the tracker.
 */
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { logger } from "firebase-functions";
import {
  applicationForm,
  createApplication,
  DEFAULT_AUTO_APPLY,
  EMPTY_APPLY_ANSWERS,
  isFresh,
  passesMinMatch,
  recordText,
  startOfUtcDay,
  transition,
  type ApplyAnswers,
  type AutoApplySettings,
  type AutoApplyStatus,
  type JobDoc,
  type VaultRecord,
} from "../../shared/src/index";
import { generateJson } from "./ai";
import { fitsFor, resumesFor } from "./notify";
import type { Upsert } from "./feeds";
import { userLoader, defaultFilters } from "./users";

const db = () => getFirestore();
/** Jobs handed to the extension per check (it applies one at a time). */
const BATCH = 2;
/** A job being applied to is reserved for this long, so two checks never apply twice. */
const LEASE_MS = 10 * 60_000;

export interface NextJob {
  jobId: string;
  title: string;
  company: string;
  formKind: string;
  formUrl: string;
  description: string;
  resume: { filename: string; base64: string } | null;
}

export interface NextResponse {
  enabled: boolean;
  remainingToday: number;
  person: { firstName: string; lastName: string; email: string };
  answers: ApplyAnswers;
  jobs: NextJob[];
}

async function settingsFor(uid: string) {
  const d = (await db().doc(`users/${uid}`).get()).data() ?? {};
  const s = { ...DEFAULT_AUTO_APPLY, ...((d.autoApply ?? {}) as Partial<AutoApplySettings>) };
  return { s, d };
}

/** Jobs to apply to now (respecting consent, the daily cap and the fit bar), each with its resume. */
export async function nextJobs(uid: string): Promise<NextResponse> {
  const { s, d } = await settingsFor(uid);
  const account = await getAuth().getUser(uid);
  const person = { firstName: (d.firstName as string) ?? "", lastName: (d.lastName as string) ?? "", email: account.email ?? "" };
  const saved = (await db().doc(`users/${uid}/private/applyAnswers`).get()).data() as Partial<ApplyAnswers> | undefined;
  const answers: ApplyAnswers = {
    ...EMPTY_APPLY_ANSWERS,
    ...(saved ?? {}),
    eeo: { ...EMPTY_APPLY_ANSWERS.eeo, ...(saved?.eeo ?? {}) },
    needsSponsorship: d.profile?.needsSponsorship === true,
  };
  // School and current employer come from Experience when not saved explicitly.
  const recs = (await db().collection(`users/${uid}/vault`).get()).docs.map((x) => x.data() as VaultRecord);
  const latest = (kind: string) => recs.filter((r) => r.kind === kind).sort((a, b) => (b.end === "present" ? "9999" : b.end).localeCompare(a.end === "present" ? "9999" : a.end))[0];
  if (!answers.school) answers.school = latest("education")?.org ?? "";
  if (!answers.currentCompany) answers.currentCompany = recs.find((r) => r.kind === "experience" && /present/i.test(r.end))?.org ?? "";
  const empty = { enabled: false, remainingToday: 0, person, answers, jobs: [] };
  if (!s.enabled || !s.consentAt || !s.enabledAt || !account.emailVerified) return empty;

  const now = Date.now();
  const log = db().collection(`users/${uid}/autoApply`);
  const today = (await log.where("at", ">=", startOfUtcDay(now)).where("status", "==", "applied").count().get()).data().count;
  const remaining = Math.max(0, s.dailyCap - today);
  if (!remaining) return { ...empty, enabled: true };

  const candidates = await db().collection(`users/${uid}/jobs`).where("firstSeenAt", ">=", s.enabledAt).orderBy("firstSeenAt", "desc").limit(60).get();
  const fresh: Upsert[] = [];
  for (const doc of candidates.docs) {
    const job = doc.data() as JobDoc;
    if (job.dismissed || !isFresh(job.postedAt, now, undefined, true) || !applicationForm(job)) continue;
    const prior = (await log.doc(doc.id).get()).data();
    if (prior && !(prior.status === "in_progress" && (prior.leaseUntil ?? 0) < now)) continue;
    fresh.push({ id: doc.id, job });
    if (fresh.length >= BATCH * 3) break;
  }
  if (!fresh.length) return { ...empty, enabled: true, remainingToday: remaining };

  const getUser = userLoader(await defaultFilters());
  const user = await getUser(uid);
  const fit = await fitsFor(uid, fresh, user.fit);
  const chosen = fresh.filter((m) => passesMinMatch(fit.fits[m.id], s.minFit)).slice(0, Math.min(BATCH, remaining));
  if (!chosen.length) return { ...empty, enabled: true, remainingToday: remaining };

  const { attachments, names } = await resumesFor(uid, user, chosen, fit);
  const jobs: NextJob[] = [];
  for (const m of chosen) {
    const form = applicationForm(m.job)!;
    const att = attachments.find((a) => a.filename === names[m.id]);
    await log.doc(m.id).set({ jobId: m.id, company: m.job.company, title: m.job.title, applyUrl: form.url, status: "in_progress", reason: "", at: now, leaseUntil: now + LEASE_MS });
    jobs.push({
      jobId: m.id,
      title: m.job.title,
      company: m.job.company,
      formKind: form.kind,
      formUrl: form.url,
      description: m.job.description.slice(0, 6000),
      resume: att ? { filename: att.filename, base64: att.content } : null,
    });
  }
  return { enabled: true, remainingToday: remaining, person, answers, jobs };
}

export interface FormQuestion {
  label: string;
  kind: string;
  options: string[];
  required: boolean;
}

const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    answers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          answer: { type: "string", description: "The answer, or exactly UNKNOWN if the facts don't support one" },
        },
        required: ["index", "answer"],
      },
    },
  },
  required: ["answers"],
};

const ANSWER_SYSTEM = `You fill in job application questions for a candidate, in the first person, using ONLY the facts given
(their Experience entries, saved answers and the job posting). Rules:
- Never invent experience, skills, employers, numbers, dates, licenses, clearances or certifications.
- For factual questions (yes/no, years, licenses, clearance, previous employment here, languages) answer only if the facts state it; otherwise answer exactly UNKNOWN.
- When options are listed, the answer must be one of the options, copied exactly, or UNKNOWN.
- Agreements/acknowledgements the candidate must accept to apply (privacy notice, arbitration, AI-use policy, "I certify the information is true") may be answered with the accepting option.
- Free-text questions (e.g. "Why do you want to work here?"): 2-4 plain sentences connecting the candidate's real experience to the posting. No hype, no filler, no em dashes.
- Optional questions you have no facts for: UNKNOWN.`;

/** AI answers for questions the saved answers don't cover. UNKNOWN (or a failure) comes back as null. */
export async function answerQuestions(uid: string, jobId: string, questions: FormQuestion[]): Promise<(string | null)[]> {
  const job = (await db().doc(`users/${uid}/jobs/${jobId}`).get()).data() as JobDoc | undefined;
  if (!job || !questions.length) return questions.map(() => null);
  const records = (await db().collection(`users/${uid}/vault`).get()).docs.map((d) => ({ ...(d.data() as VaultRecord), id: d.id }));
  const saved = (await db().doc(`users/${uid}/private/applyAnswers`).get()).data() ?? {};
  const facts = records.map((r) => `- [${r.kind}] ${recordText(r).replace(/\n+/g, " | ")}`).join("\n").slice(0, 9000);
  const qs = questions
    .slice(0, 25)
    .map((q, i) => `${i}. ${q.label}${q.required ? " (required)" : ""}${q.options.length ? `\n   Options: ${q.options.slice(0, 30).join(" | ")}` : ""}`)
    .join("\n");
  const prompt = `JOB: ${job.title} at ${job.company}\n${job.description.slice(0, 5000)}\n\nCANDIDATE EXPERIENCE:\n${facts}\n\nSAVED ANSWERS: ${JSON.stringify({ ...saved, eeo: undefined })}\n\nQUESTIONS:\n${qs}`;
  const out = await generateJson<{ answers: { index: number; answer: string }[] }>(ANSWER_SYSTEM, prompt, ANSWER_SCHEMA);
  return questions.map((q, i) => {
    const a = out?.answers?.find((x) => x.index === i)?.answer?.trim();
    if (!a || /^unknown$/i.test(a)) return null;
    if (q.options.length && !q.options.includes(a)) return null;
    return a.slice(0, 2000);
  });
}

/** Record what happened; a submitted application goes into the tracker as Applied. */
export async function reportResult(uid: string, jobId: string, status: AutoApplyStatus, reason: string, aiAnswers: Record<string, string> = {}) {
  const now = Date.now();
  const jobRef = db().doc(`users/${uid}/jobs/${jobId}`);
  const job = (await jobRef.get()).data() as JobDoc | undefined;
  if (!job) throw new Error("Job not found");
  await db().doc(`users/${uid}/autoApply/${jobId}`).set(
    { jobId, company: job.company, title: job.title, status, reason: reason.slice(0, 500), at: now, leaseUntil: FieldValue.delete(), aiAnswers: Object.fromEntries(Object.entries(aiAnswers).slice(0, 25).map(([k, v]) => [k.slice(0, 200), v.slice(0, 2000)])) },
    { merge: true },
  );
  if (status !== "applied") return;
  const apps = db().collection(`users/${uid}/applications`);
  const existing = await apps.where("jobId", "==", jobId).limit(1).get();
  if (!existing.empty) {
    const ref = existing.docs[0].ref;
    const cur = { ...(existing.docs[0].data() as Omit<ReturnType<typeof createApplication>, "id">), id: ref.id };
    const next = transition(cur, "applied", "apply", now, "Applied automatically by Dibs");
    const { id: _id, ...data } = next;
    await ref.set(data);
    return;
  }
  const ref = apps.doc();
  const base = createApplication({ company: job.company, title: job.title, url: job.applyUrl, location: job.location, source: "radar", jobId, postedAt: job.postedAt, notes: "" }, now, ref.id);
  const app = transition(base, "applied", "apply", now, "Applied automatically by Dibs");
  const { id: _id, ...data } = app;
  await ref.set(data);
  logger.info(`auto-applied ${uid}/${jobId}`);
}
