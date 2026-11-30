import { fetchAndActivate, getRemoteConfig, getValue, type RemoteConfig } from "firebase/remote-config";
import { getFirebase } from "./app";

/**
 * Remote Config holds everything we may want to tune without shipping a new extension build:
 * model names, prompts, and default radar filters. These defaults are used offline / before fetch.
 */
export const RC_DEFAULTS = {
  // Cloud fallback for high-volume extraction (skills, scoring, page scan): fastest current model.
  // Model IDs checked against firebase.google.com/docs/ai-logic/models (Nov 2026).
  cloud_model: "gemini-3.5-flash-lite",
  // Cloud fallback where wording and judgment matter (bullets, fact checks, gap questions, import).
  cloud_model_quality: "gemini-4-hydrogen",
  // Function calling runs in the cloud only (Gemini Nano does not support tools).
  chat_model: "gemini-4-hydrogen",
  // AI provider for app calls: "agent_platform" (Vertex AI, postpaid on Blaze) or "google" (Gemini Developer API).
  ai_backend: "agent_platform",
  ai_location: "global",
  // JSON map of prompt templates; keys are AI task names. Empty values fall back to code defaults.
  prompts: "{}",
  // Default radar filters for new users (comma separated).
  default_title_keywords: "engineer,developer",
  default_locations: "",
} as const;

export type RcKey = keyof typeof RC_DEFAULTS;

let rc: RemoteConfig | undefined;
let ready: Promise<void> | undefined;

export function initRemoteConfig(): Promise<void> {
  if (ready) return ready;
  rc = getRemoteConfig(getFirebase().app);
  rc.settings.minimumFetchIntervalMillis = import.meta.env.DEV ? 60_000 : 3_600_000;
  rc.defaultConfig = { ...RC_DEFAULTS };
  ready = fetchAndActivate(rc)
    .then(() => undefined)
    .catch((err) => console.warn("Remote Config fetch failed; using defaults", err));
  return ready;
}

export function rcString(key: RcKey): string {
  if (!rc) return RC_DEFAULTS[key];
  return getValue(rc, key).asString() || RC_DEFAULTS[key];
}

export function rcPrompt(task: string, fallback: string): string {
  try {
    const map = JSON.parse(rcString("prompts")) as Record<string, string>;
    return map[task]?.trim() || fallback;
  } catch {
    return fallback;
  }
}
