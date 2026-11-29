import { doc, getDoc, setDoc } from "firebase/firestore";
import { EMPTY_PROFILE, SENIORITY_EXCLUDES, type RadarFilters, type UserProfile } from "@earlybird/shared";
import { getFirebase } from "../firebase/app";
import { auth } from "../firebase/auth";

function uid(): string {
  const u = auth().currentUser;
  if (!u) throw new Error("Not signed in");
  return u.uid;
}
const userDoc = () => doc(getFirebase().db, "users", uid());

const clean = (xs: string[], max = 50) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))].slice(0, max);

export async function loadProfile(): Promise<UserProfile & { notify: boolean; notifyEmail: string }> {
  const d = (await getDoc(userDoc())).data() ?? {};
  const p = (d.profile ?? {}) as Partial<UserProfile>;
  return {
    ...EMPTY_PROFILE,
    ...p,
    targetRoles: p.targetRoles ?? (d.filters?.titleKeywords as string[] | undefined) ?? [],
    locations: p.locations ?? (d.filters?.locations as string[] | undefined) ?? [],
    notify: d.notify !== false,
    notifyEmail: (d.notifyEmail as string) || (d.email as string) || auth().currentUser?.email || "",
  };
}

/**
 * Saves the profile and derives the radar filters from it, so "roles I'm aiming for" is the single
 * source of truth for which postings get matched and emailed.
 */
export async function saveProfile(p: UserProfile & { notify: boolean; notifyEmail: string }): Promise<void> {
  const profile: UserProfile = {
    targetRoles: clean(p.targetRoles),
    locations: clean(p.locations),
    seniority: p.seniority,
    skills: clean(p.skills, 100),
    minMatch: [0, 30, 50, 70].includes(p.minMatch) ? p.minMatch : 0,
  };
  const filters: RadarFilters = {
    titleKeywords: profile.targetRoles.map((r) => r.toLowerCase()),
    locations: profile.locations,
    excludeKeywords: SENIORITY_EXCLUDES[profile.seniority],
  };
  await setDoc(userDoc(), { profile, filters, notify: p.notify, notifyEmail: p.notifyEmail.trim() }, { merge: true });
}

/** True once the user has told us what they're looking for (used to steer first-run users to Profile). */
export async function hasProfile(): Promise<boolean> {
  const d = (await getDoc(userDoc())).data() ?? {};
  return Boolean(d.profile?.targetRoles?.length);
}
