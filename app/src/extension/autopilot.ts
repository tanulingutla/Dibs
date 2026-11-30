/**
 * Auto-apply, run by the extension's service worker every few minutes while Chrome is open.
 *
 * For each job the server hands out (fresh, matching, under the daily cap, with a tailored resume):
 * open its official application form in a background tab, read the questions, fill them from the
 * user's saved answers (and AI answers grounded in their Experience), submit, and confirm.
 * Anything Dibs can't answer truthfully, a CAPTCHA, or an error stops that job and marks it
 * "Needs you" with the form link. Dibs never bypasses a CAPTCHA.
 */
import { initializeApp, getApps } from "firebase/app";
import { getAuth } from "auth-sdk";
import { getFunctions, httpsCallable } from "firebase/functions";
import { planForm, type ApplyAnswers, type FieldPlan, type FormField } from "@earlybird/shared";
import { env } from "../config";
import { checkResult, fillForm, scanForm, submitForm, type FillInstruction, type ScanResult } from "./formfill";

export const AUTOPILOT_ALARM = "dibs-autoapply";
const PERIOD_MIN = 3;
const LOCK_KEY = "autopilotRunningSince";
/** A run that hasn't finished in this long is assumed dead (the worker was stopped). */
const LOCK_STALE_MS = 15 * 60_000;

interface NextJob {
  jobId: string;
  title: string;
  company: string;
  formKind: string;
  formUrl: string;
  description: string;
  resume: { filename: string; base64: string } | null;
}
interface NextResponse {
  enabled: boolean;
  remainingToday: number;
  person: { firstName: string; lastName: string; email: string };
  answers: ApplyAnswers;
  jobs: NextJob[];
}
type Status = "applied" | "needs_you" | "failed" | "skipped";
interface Outcome {
  status: Status;
  reason: string;
  aiAnswers?: Record<string, string>;
}

function services() {
  // The default app name shares the side panel's saved sign-in (IndexedDB) in this worker.
  const app = getApps()[0] ?? initializeApp(env.firebase);
  return { auth: getAuth(app), fns: getFunctions(app, "us-central1") };
}

/**
 * Waits without letting Chrome stop the worker: any extension API call resets its idle timer.
 */
async function pause(ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, Math.min(10_000, end - Date.now())));
    await chrome.runtime.getPlatformInfo();
  }
}

async function run<T, A extends unknown[]>(tabId: number, func: (...args: A) => T | Promise<T>, args?: A): Promise<T> {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: func as never, args: (args ?? []) as never });
  return res?.result as T;
}

async function waitForLoad(tabId: number) {
  for (let i = 0; i < 60; i++) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") break;
    await new Promise((r) => setTimeout(r, 500));
  }
  // Forms are rendered by scripts after load.
  await pause(2500);
}

async function applyOne(job: NextJob, ctx: NextResponse): Promise<Outcome> {
  const { fns } = services();
  const tab = await chrome.tabs.create({ url: job.formUrl, active: false });
  const tabId = tab.id!;
  try {
    await waitForLoad(tabId);
    const scan = await run<ScanResult, []>(tabId, scanForm);
    if (!scan) return { status: "failed", reason: "The application page didn't load." };
    if (scan.captcha) return { status: "needs_you", reason: "The form asks for a CAPTCHA, which Dibs never bypasses." };
    if (!scan.questions.length || !scan.hasSubmit) return { status: "needs_you", reason: "Dibs couldn't find the application form on this page." };

    const fields = scan.questions as FormField[];
    const { plan, unknown } = planForm(fields, ctx.answers, ctx.person);
    const missing: string[] = [];
    const aiAnswers: Record<string, string> = {};

    // File questions other than the resume (e.g. a required cover letter) need the user.
    const askable = unknown.filter((f) => {
      if (f.kind !== "file") return true;
      if (f.required) missing.push(f.label);
      return false;
    });
    if (askable.length) {
      const call = httpsCallable<{ jobId: string; questions: Omit<FormField, "id">[] }, { answers: (string | null)[] }>(fns, "autoApplyAnswer");
      const res = await call({ jobId: job.jobId, questions: askable.map(({ label, kind, options, required }) => ({ label, kind, options, required })) });
      askable.forEach((f, i) => {
        const a = res.data.answers[i];
        if (a) {
          plan.push(f.kind === "checkbox" ? { id: f.id, values: [a] } : { id: f.id, value: a });
          aiAnswers[f.label] = a;
        } else if (f.required) missing.push(f.label);
      });
    }
    const resumeField = plan.some((p) => p.resume);
    if (resumeField && !job.resume && fields.some((f) => f.kind === "file" && f.required)) missing.push("Resume (couldn't build one from your Experience)");
    if (missing.length) return { status: "needs_you", reason: `Needs your answer: ${missing.slice(0, 5).join("; ")}`, aiAnswers };

    const instructions: FillInstruction[] = plan
      .map((p: FieldPlan): FillInstruction | null =>
        p.resume ? (job.resume ? { id: p.id, file: { name: job.resume.filename, base64: job.resume.base64, type: "application/pdf" } } : null) : { id: p.id, value: p.value, values: p.values },
      )
      .filter((x): x is FillInstruction => !!x);
    const filled = await run<{ filled: number; problems: string[] }, [FillInstruction[]]>(tabId, fillForm, [instructions]);
    if (!filled || filled.problems.length) {
      return { status: "needs_you", reason: `Some answers didn't fit the form: ${(filled?.problems ?? ["unknown error"]).slice(0, 3).join("; ")}`, aiAnswers };
    }

    await pause(1000);
    const clicked = await run<boolean, []>(tabId, submitForm);
    if (!clicked) return { status: "needs_you", reason: "Couldn't find the submit button.", aiAnswers };
    for (let i = 0; i < 15; i++) {
      await pause(2000);
      const r = await run<{ state: string; message: string }, []>(tabId, checkResult).catch(() => null);
      if (!r || r.state === "pending") continue;
      if (r.state === "success") return { status: "applied", reason: "", aiAnswers };
      if (r.state === "captcha") return { status: "needs_you", reason: "The form asked for a CAPTCHA after submitting, which Dibs never bypasses.", aiAnswers };
      return { status: "needs_you", reason: `The form reported a problem: ${r.message || "check the highlighted fields"}`, aiAnswers };
    }
    return { status: "needs_you", reason: "Submitted, but no confirmation appeared. Check your email for a confirmation before re-applying.", aiAnswers };
  } finally {
    await chrome.tabs.remove(tabId).catch(() => undefined);
  }
}

/** One pass: ask the server for due jobs and apply to each, one at a time. */
export async function runAutopilot(): Promise<{ applied: number; needsYou: number } | null> {
  const now = Date.now();
  const lock = (await chrome.storage.local.get(LOCK_KEY))[LOCK_KEY] as number | undefined;
  if (lock && now - lock < LOCK_STALE_MS) return null;
  await chrome.storage.local.set({ [LOCK_KEY]: now });
  try {
    const { auth, fns } = services();
    await auth.authStateReady();
    if (!auth.currentUser) return null;
    const next = await httpsCallable<void, NextResponse>(fns, "autoApplyNext")();
    const ctx = next.data;
    if (!ctx.enabled || !ctx.jobs.length) return { applied: 0, needsYou: 0 };
    const report = httpsCallable<{ jobId: string; status: Status; reason: string; aiAnswers?: Record<string, string> }, { ok: boolean }>(fns, "autoApplyReport");
    let applied = 0;
    let needsYou = 0;
    for (const [i, job] of ctx.jobs.entries()) {
      if (i > 0) await pause(20_000 + Math.random() * 20_000); // pace applications like a person would
      let outcome: Outcome;
      try {
        outcome = await applyOne(job, ctx);
      } catch (e) {
        outcome = { status: "failed", reason: `Dibs hit an error: ${(e as Error).message}`.slice(0, 300) };
      }
      if (outcome.status === "applied") applied++;
      else needsYou++;
      await report({ jobId: job.jobId, status: outcome.status, reason: outcome.reason, aiAnswers: outcome.aiAnswers }).catch((e) => console.error("report failed", e));
    }
    await chrome.storage.local.set({ autopilotLastRun: { at: Date.now(), applied, needsYou } });
    return { applied, needsYou };
  } catch (e) {
    console.error("autopilot", e);
    return null;
  } finally {
    await chrome.storage.local.remove(LOCK_KEY);
  }
}

export function startAutopilot() {
  chrome.alarms.get(AUTOPILOT_ALARM).then((a) => {
    if (!a) chrome.alarms.create(AUTOPILOT_ALARM, { periodInMinutes: PERIOD_MIN, delayInMinutes: 1 });
  });
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === AUTOPILOT_ALARM) void runAutopilot();
  });
}
