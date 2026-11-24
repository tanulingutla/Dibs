import { initializeApp, type FirebaseApp } from "firebase/app";
import {
  initializeAppCheck,
  CustomProvider,
  ReCaptchaEnterpriseProvider,
  type AppCheck,
} from "firebase/app-check";
import { getFirestore, type Firestore } from "firebase/firestore";
import { env, IS_EXTENSION, missingConfig } from "../config";

declare global {
  // eslint-disable-next-line no-var
  var FIREBASE_APPCHECK_DEBUG_TOKEN: boolean | string | undefined;
}

let app: FirebaseApp | undefined;
let appCheck: AppCheck | undefined;
let db: Firestore | undefined;

/**
 * App Check strategy
 * - Web dashboard: reCAPTCHA Enterprise when a site key is configured.
 * - Chrome extension (and local dev): the debug provider. reCAPTCHA cannot run on
 *   chrome-extension:// origins, and MV3 forbids loading its remote script.
 *   The debug token must be registered in the Firebase console and is read from
 *   a gitignored .env.local, never from source.
 */
function setUpAppCheck(firebaseApp: FirebaseApp): AppCheck {
  const useDebug = IS_EXTENSION || import.meta.env.DEV || !env.recaptchaSiteKey;
  if (useDebug) {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = env.appCheckDebugToken || true;
    // In debug mode the SDK never calls this provider, but initialize() still runs,
    // so use a no-op provider instead of one that would inject a remote script.
    const provider = new CustomProvider({
      getToken: () => Promise.reject(new Error("Debug App Check provider should be used")),
    });
    return initializeAppCheck(firebaseApp, { provider, isTokenAutoRefreshEnabled: true });
  }
  return initializeAppCheck(firebaseApp, {
    provider: new ReCaptchaEnterpriseProvider(env.recaptchaSiteKey),
    isTokenAutoRefreshEnabled: true,
  });
}

export function getFirebase() {
  if (missingConfig.length) {
    throw new Error(`Missing Firebase config: ${missingConfig.join(", ")}. Copy app/.env.example to app/.env.local.`);
  }
  if (!app) {
    app = initializeApp(env.firebase);
    appCheck = setUpAppCheck(app);
    db = getFirestore(app);
  }
  return { app, appCheck: appCheck!, db: db! };
}
