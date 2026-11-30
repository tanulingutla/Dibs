/**
 * Per-user settings for the poller. Alerts go only to the address on the user's Google account
 * (verified by Google), never to an address typed into a form, so nobody can point alerts at a stranger.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getRemoteConfig } from "firebase-admin/remote-config";
import { logger } from "firebase-functions";
import { parseList, type FitUser, type RadarFilters, type UserProfile } from "../../shared/src/index";

const db = () => getFirestore();

export interface UserCtx {
  uid: string;
  /** Verified sign-in email, or null if the account has none / isn't verified. */
  email: string | null;
  fit: FitUser;
  /** Only email jobs whose overall fit is at least this %. */
  minMatch: number;
  notify: boolean;
  filters: RadarFilters;
}

let warnedRc = false;

/** Default radar filters come from the Remote Config *server* template (falls back to built-ins). */
export async function defaultFilters(): Promise<RadarFilters> {
  const defaults = { default_title_keywords: "engineer,developer", default_locations: "", default_exclude_keywords: "" };
  try {
    const template = await getRemoteConfig().getServerTemplate({ defaultConfig: defaults });
    const cfg = template.evaluate();
    return {
      titleKeywords: parseList(cfg.getString("default_title_keywords")),
      locations: parseList(cfg.getString("default_locations")),
      excludeKeywords: parseList(cfg.getString("default_exclude_keywords")),
    };
  } catch (e) {
    // No server template published yet is normal; say so once per instance, not every run.
    if (!warnedRc) logger.info(`Remote Config server template not available (${(e as Error).message.slice(0, 80)}); using built-in defaults`);
    warnedRc = true;
    return { titleKeywords: parseList(defaults.default_title_keywords), locations: [], excludeKeywords: [] };
  }
}

export type GetUser = (uid: string) => Promise<UserCtx>;

/** Loads each user once per run. */
export function userLoader(fallback: RadarFilters): GetUser {
  const cache = new Map<string, Promise<UserCtx>>();
  return (uid) => {
    let p = cache.get(uid);
    if (!p) {
      p = (async () => {
        const [snap, account] = await Promise.all([db().doc(`users/${uid}`).get(), getAuth().getUser(uid).catch(() => null)]);
        const d = snap.data() ?? {};
        const f = d.filters as Partial<RadarFilters> | undefined;
        const profile = (d.profile ?? {}) as Partial<UserProfile>;
        return {
          uid,
          email: account?.email && account.emailVerified ? account.email : null,
          notify: d.notify !== false,
          fit: {
            skills: Array.isArray(profile.skills) ? profile.skills : [],
            seniority: profile.seniority ?? "",
            needsSponsorship: profile.needsSponsorship === true,
          },
          minMatch: typeof profile.minMatch === "number" ? profile.minMatch : 0,
          filters: f ? { titleKeywords: f.titleKeywords ?? [], excludeKeywords: f.excludeKeywords ?? [], locations: f.locations ?? [] } : fallback,
        };
      })();
      cache.set(uid, p);
    }
    return p;
  };
}

/** Per-user secret for one-click unsubscribe links (server-only document). */
export async function unsubscribeToken(uid: string): Promise<string> {
  const ref = db().doc(`users/${uid}/private/alerts`);
  const snap = await ref.get();
  const existing = snap.data()?.token as string | undefined;
  if (existing) return existing;
  const token = randomBytes(18).toString("base64url");
  await ref.set({ token, createdAt: Date.now() }, { merge: true });
  return token;
}

export async function checkUnsubscribeToken(uid: string, token: string): Promise<boolean> {
  if (!/^[\w-]{1,128}$/.test(uid) || !token) return false;
  const snap = await db().doc(`users/${uid}/private/alerts`).get();
  const real = snap.data()?.token as string | undefined;
  return !!real && real.length === token.length && timingSafeEqual(Buffer.from(real), Buffer.from(token));
}
