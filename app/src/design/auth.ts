/** DESIGN MODE ONLY: a signed-in sample user, no network. */
export interface User {
  uid: string;
  email: string | null;
  displayName: string | null;
  emailVerified: boolean;
  getIdToken: (force?: boolean) => Promise<string>;
}
export type Auth = { currentUser: User | null };

const user: User = { uid: "design-user", email: "you@example.com", displayName: "Design preview", emailVerified: true, getIdToken: async () => "" };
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
export const createUserWithEmailAndPassword = async () => ({ user });
export const signInWithEmailAndPassword = async () => ({ user });
export const sendEmailVerification = async () => {};
export const sendPasswordResetEmail = async () => {};
export const updateProfile = async () => {};
export const reload = async () => {};
export const reauthenticateWithCredential = async () => ({ user });
export const EmailAuthProvider = { credential: () => ({}) };
export const googleSignIn = async () => {};
