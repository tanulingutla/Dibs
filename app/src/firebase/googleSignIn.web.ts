import { GoogleAuthProvider, signInWithPopup, type Auth, type User } from "auth-sdk";

/** Web dashboard: standard Firebase Google popup. */
export async function googleSignIn(auth: Auth): Promise<User> {
  return (await signInWithPopup(auth, new GoogleAuthProvider())).user;
}
