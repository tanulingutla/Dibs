// "auth-sdk" is aliased in vite.config.ts: firebase/auth for the web dashboard,
// firebase/auth/web-extension for the MV3 extension. Both support email + password accounts.
import {
  createUserWithEmailAndPassword,
  deleteUser,
  EmailAuthProvider,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
  updateProfile,
  type User,
} from "auth-sdk";
import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { getFirebase } from "./app";

export type { User };

/** Version of the Terms and Privacy Policy a user accepted (bump when the documents change). */
export const POLICY_VERSION = "2026-11-30";
/** Minimum age to create an account. */
export const MIN_AGE = 16;

export function auth() {
  return getAuth(getFirebase().app);
}

export function watchUser(cb: (u: User | null) => void) {
  return onAuthStateChanged(auth(), cb);
}

export interface SignUpInput {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  /** "YYYY-MM-DD" */
  dateOfBirth: string;
  acceptedTerms: boolean;
  acceptedPrivacy: boolean;
}

/** Whole years between a "YYYY-MM-DD" birth date and today. */
export function ageOn(dateOfBirth: string, today = new Date()): number {
  const [y, m, d] = dateOfBirth.split("-").map(Number);
  if (!y || !m || !d) return NaN;
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age--;
  return age;
}

/** Create an account, store the profile and consent, and send the email verification link. */
export async function signUp(input: SignUpInput): Promise<User> {
  if (!input.acceptedTerms || !input.acceptedPrivacy) throw new Error("Please accept the Terms of Use and the Privacy Policy.");
  if (!(ageOn(input.dateOfBirth) >= MIN_AGE)) throw new Error(`You need to be at least ${MIN_AGE} to use Earlybird.`);
  const { user } = await createUserWithEmailAndPassword(auth(), input.email.trim(), input.password);
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  await updateProfile(user, { displayName: `${firstName} ${lastName}`.trim() });
  const now = Date.now();
  await setDoc(
    doc(getFirebase().db, "users", user.uid),
    {
      firstName,
      lastName,
      email: user.email,
      dateOfBirth: input.dateOfBirth,
      termsAcceptedAt: now,
      privacyAcceptedAt: now,
      policyVersion: POLICY_VERSION,
      createdAt: now,
      lastSignInAt: serverTimestamp(),
    },
    { merge: true },
  );
  await sendEmailVerification(user).catch(() => undefined);
  return user;
}

export async function signInWithPassword(email: string, password: string): Promise<User> {
  const { user } = await signInWithEmailAndPassword(auth(), email.trim(), password);
  await setDoc(doc(getFirebase().db, "users", user.uid), { lastSignInAt: serverTimestamp() }, { merge: true }).catch(() => undefined);
  return user;
}

export async function resetPassword(email: string): Promise<void> {
  await sendPasswordResetEmail(auth(), email.trim());
}

export async function resendVerification(): Promise<void> {
  const user = auth().currentUser;
  if (user) await sendEmailVerification(user);
}

/** Re-read the account (after the user clicks the verification link in another tab). */
export async function refreshUser(): Promise<User | null> {
  const user = auth().currentUser;
  if (!user) return null;
  await reload(user);
  await user.getIdToken(true);
  return auth().currentUser;
}

export async function signOut() {
  await fbSignOut(auth());
}

/**
 * Delete the account (a Cloud Function then deletes everything stored for it). Firebase requires a
 * recent sign-in, so we confirm the password first.
 */
export async function deleteAccount(password: string): Promise<void> {
  const user = auth().currentUser;
  if (!user?.email) throw new Error("Not signed in");
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  await deleteUser(user);
}

/** Readable messages for the Firebase Auth errors people actually hit. */
export function authErrorMessage(e: unknown): string {
  const code = (e as { code?: string }).code ?? "";
  const map: Record<string, string> = {
    "auth/email-already-in-use": "An account with this email already exists. Sign in instead.",
    "auth/invalid-email": "That email address doesn't look right.",
    "auth/weak-password": "Choose a stronger password (at least 8 characters, with a letter and a number).",
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/wrong-password": "Email or password is incorrect.",
    "auth/user-not-found": "Email or password is incorrect.",
    "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
    "auth/network-request-failed": "No connection. Check your internet and try again.",
    "auth/operation-not-allowed": "Email sign-in isn't enabled yet for this app.",
    "auth/requires-recent-login": "For security, sign in again and retry.",
  };
  return map[code] ?? (e instanceof Error ? e.message : String(e));
}
