import { GoogleAuthProvider, signInWithCredential, type Auth, type User } from "auth-sdk";

/** Google OAuth access token from Chrome's identity API. */
export async function chromeGoogleToken(interactive: boolean, scopes?: string[]): Promise<string> {
  if (!chrome.identity) throw new Error("Google sign-in isn't available in this version of the extension. Use email and password.");
  const res = await chrome.identity.getAuthToken({ interactive, ...(scopes ? { scopes } : {}) });
  if (!res?.token) throw new Error("Google sign-in was cancelled.");
  return res.token;
}

/** MV3 cannot open Firebase's auth popup; use chrome.identity and exchange the token. */
export async function googleSignIn(auth: Auth): Promise<User> {
  const token = await chromeGoogleToken(true);
  return (await signInWithCredential(auth, GoogleAuthProvider.credential(null, token))).user;
}
