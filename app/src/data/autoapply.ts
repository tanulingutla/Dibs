import { collection, doc, getDoc, limit, onSnapshot, orderBy, query, setDoc } from "firebase/firestore";
import { DEFAULT_AUTO_APPLY, EMPTY_APPLY_ANSWERS, type ApplyAnswers, type AutoApplyLog, type AutoApplySettings } from "@earlybird/shared";
import { getFirebase } from "../firebase/app";
import { auth } from "../firebase/auth";
import { IS_EXTENSION } from "../config";

function uid(): string {
  const u = auth().currentUser;
  if (!u) throw new Error("Not signed in");
  return u.uid;
}

/** Saved answers (sponsorship comes from the profile, so it isn't stored here). */
export type SavedAnswers = Omit<ApplyAnswers, "needsSponsorship">;

export async function loadAutoApply(): Promise<{ settings: AutoApplySettings; answers: SavedAnswers }> {
  const { db } = getFirebase();
  const [user, saved] = await Promise.all([getDoc(doc(db, "users", uid())), getDoc(doc(db, "users", uid(), "private", "applyAnswers"))]);
  const s = (user.data()?.autoApply ?? {}) as Partial<AutoApplySettings>;
  const a = (saved.data() ?? {}) as Partial<SavedAnswers>;
  const { needsSponsorship: _n, ...empty } = EMPTY_APPLY_ANSWERS;
  return {
    settings: { ...DEFAULT_AUTO_APPLY, ...s },
    answers: { ...empty, ...a, eeo: { ...empty.eeo, ...(a.eeo ?? {}) } },
  };
}

export async function saveAutoApply(settings: AutoApplySettings): Promise<void> {
  const clean: AutoApplySettings = {
    enabled: settings.enabled,
    dailyCap: Math.max(1, Math.min(30, Math.round(settings.dailyCap))),
    minFit: [0, 30, 50, 70].includes(settings.minFit) ? settings.minFit : 0,
    enabledAt: settings.enabledAt,
    consentAt: settings.consentAt,
  };
  await setDoc(doc(getFirebase().db, "users", uid()), { autoApply: clean }, { merge: true });
}

export async function saveApplyAnswers(a: SavedAnswers): Promise<void> {
  const t = (v: string, max: number) => (v ?? "").trim().slice(0, max);
  const data = {
    phone: t(a.phone, 40),
    linkedin: t(a.linkedin, 300),
    github: t(a.github, 300),
    website: t(a.website, 300),
    city: t(a.city, 100),
    state: t(a.state, 100),
    country: t(a.country, 100),
    authorizedToWork: !!a.authorizedToWork,
    willingToRelocate: !!a.willingToRelocate,
    salaryExpectation: t(a.salaryExpectation, 100),
    earliestStart: t(a.earliestStart, 100),
    howDidYouHear: t(a.howDidYouHear, 100),
    pronouns: t(a.pronouns, 40),
    currentCompany: t(a.currentCompany, 200),
    school: t(a.school, 200),
    eeo: {
      gender: t(a.eeo.gender, 100),
      raceEthnicity: t(a.eeo.raceEthnicity, 100),
      hispanicLatino: t(a.eeo.hispanicLatino, 100),
      veteran: t(a.eeo.veteran, 100),
      disability: t(a.eeo.disability, 100),
    },
    updatedAt: Date.now(),
  };
  await setDoc(doc(getFirebase().db, "users", uid(), "private", "applyAnswers"), data);
}

/** Live list of what auto-apply did, newest first. */
export function watchAutoApplyLog(cb: (rows: (AutoApplyLog & { id: string })[]) => void, onError: (e: unknown) => void) {
  const q = query(collection(getFirebase().db, "users", uid(), "autoApply"), orderBy("at", "desc"), limit(60));
  return onSnapshot(
    q,
    (snap) => cb(snap.docs.map((d) => ({ ...(d.data() as AutoApplyLog), id: d.id }))),
    onError,
  );
}

/** Ask the extension's worker to check for jobs now instead of waiting for the next alarm. */
export async function runAutoApplyNow(): Promise<{ applied: number; needsYou: number } | null> {
  if (!IS_EXTENSION) return null;
  const res = (await chrome.runtime.sendMessage({ type: "dibs:autoapply-now" })) as { ok: boolean; result: { applied: number; needsYou: number } | null } | undefined;
  return res?.result ?? null;
}
