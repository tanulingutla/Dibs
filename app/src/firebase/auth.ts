// "auth-sdk" is aliased in vite.config.ts: firebase/auth for the web dashboard,
// firebase/auth/web-extension for the MV3 extension. "#google-sign-in" picks the
// matching sign-in flow (popup on web, chrome.identity in the extension).
import { getAuth, onAuthStateChanged, signOut as fbSignOut, type User } from "auth-sdk";
import { googleSignIn } from "#google-sign-in";
import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { getFirebase } from "./app";
import { IS_EXTENSION } from "../config";

export type { User };

export function auth() {
  return getAuth(getFirebase().app);
}

export function watchUser(cb: (u: User | null) => void) {
  return onAuthStateChanged(auth(), cb);
}

export async function signIn(): Promise<User> {
  const user = await googleSignIn(auth());
  // Profile doc: the poller reads the email + filters from here.
  await setDoc(
    doc(getFirebase().db, "users", user.uid),
    { email: user.email, displayName: user.displayName, lastSignInAt: serverTimestamp() },
    { merge: true },
  );
  return user;
}

export async function signOut() {
  if (IS_EXTENSION) {
    try {
      const res = await chrome.identity.getAuthToken({ interactive: false });
      if (res?.token) await chrome.identity.removeCachedAuthToken({ token: res.token });
    } catch {
      /* not signed in to Chrome identity */
    }
  }
  await fbSignOut(auth());
}
