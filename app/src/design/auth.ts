/** DESIGN MODE ONLY: a signed-in sample user, no network. */
export interface User {
  uid: string;
  email: string | null;
  displayName: string | null;
}
export type Auth = { currentUser: User | null };

const user: User = { uid: "design-user", email: "alex.rivera@example.com", displayName: "Alex Rivera" };
// "?signedout" in the URL previews the sign-in screen.
const auth: Auth = { currentUser: typeof location !== "undefined" && new URLSearchParams(location.search).has("signedout") ? null : user };

export const getAuth = () => auth;
export function onAuthStateChanged(_a: Auth, cb: (u: User | null) => void) {
  queueMicrotask(() => cb(auth.currentUser));
  return () => {};
}
export class GoogleAuthProvider {
  static credential() {
    return {};
  }
  addScope() {}
}
export const signInWithCredential = async () => ({ user });
export const signInWithPopup = async () => ({ user });
export const signOut = async () => {};
export const deleteUser = async () => {};
export const googleSignIn = async () => {};
