declare const __IS_EXTENSION__: boolean;

export const APP_NAME = "Earlybird";
export const IS_EXTENSION = __IS_EXTENSION__;

const e = import.meta.env;

export const env = {
  firebase: {
    apiKey: e.VITE_FIREBASE_API_KEY as string,
    authDomain: e.VITE_FIREBASE_AUTH_DOMAIN as string,
    projectId: e.VITE_FIREBASE_PROJECT_ID as string,
    storageBucket: e.VITE_FIREBASE_STORAGE_BUCKET as string,
    messagingSenderId: e.VITE_FIREBASE_MESSAGING_SENDER_ID as string,
    appId: e.VITE_FIREBASE_APP_ID as string,
  },
  recaptchaSiteKey: (e.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY as string) || "",
  appCheckDebugToken: (e.VITE_APPCHECK_DEBUG_TOKEN as string) || "",
  dashboardUrl: (e.VITE_DASHBOARD_URL as string) || "http://localhost:5173",
};

export const missingConfig = Object.entries(env.firebase)
  .filter(([, v]) => !v)
  .map(([k]) => k);
