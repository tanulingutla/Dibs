import { doc, getDoc, setDoc } from "firebase/firestore";
import {
  classifyByRules,
  decodeBase64Url,
  gmailQuery,
  htmlToText,
  LABEL_TO_STATUS,
  matchEmailToApplication,
  transition,
  type Application,
  type EmailLabel,
  type EmailLite,
} from "@earlybird/shared";
import { runAI, OnDeviceUnavailableError, type AiMeta, type JsonSchema } from "../ai/hybrid";
import { getFirebase } from "../firebase/app";
import { auth } from "../firebase/auth";
import { rcPrompt } from "../firebase/remoteConfig";
import { setStatus } from "../data/applications";
import { IS_EXTENSION } from "../config";

/**
 * Gmail -> tracker, with a hard privacy guarantee:
 *  - Messages are fetched from Gmail straight into this extension page (gmail.readonly).
 *  - Classification is ONLY_ON_DEVICE (Gemini Nano), with an on-device rule fallback. No cloud.
 *  - Nothing from the email (body or subject) is stored. Firestore gets only the status change,
 *    a note like "email from greenhouse.io", and processed message ids (to avoid re-reading).
 */

const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAX_MESSAGES = 40;
const MAX_PROCESSED = 2000;

export interface SyncItem {
  messageId: string;
  /** Shown only in this session's UI; never persisted. */
  subject: string;
  from: string;
  date: number;
  label: EmailLabel;
  method: "on_device_ai" | "on_device_rules";
  meta?: AiMeta;
  app?: Pick<Application, "id" | "company" | "title" | "status">;
  changed: boolean;
  /** Unmatched application email: offer to add it to the tracker. */
  suggestion?: { company: string };
}

export interface SyncResult {
  items: SyncItem[];
  scanned: number;
  updated: number;
  usedNano: boolean;
}

function uid() {
  const u = auth().currentUser;
  if (!u) throw new Error("Not signed in");
  return u.uid;
}

export async function gmailToken(interactive: boolean): Promise<string> {
  if (!IS_EXTENSION) throw new Error("Gmail sync runs in the Chrome extension, so email never leaves your device.");
  if (!chrome.identity) throw new Error("Gmail sync isn't available in this version of the extension.");
  const res = await chrome.identity.getAuthToken({ interactive, scopes: ["openid", "email", "profile", GMAIL_SCOPE] });
  if (!res?.token) throw new Error("Gmail access was not granted.");
  if (res.grantedScopes && !res.grantedScopes.includes(GMAIL_SCOPE)) throw new Error("Gmail read access was not granted.");
  return res.token;
}

async function gmail<T>(token: string, path: string): Promise<T> {
  const r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 401) {
    await chrome.identity.removeCachedAuthToken({ token });
    throw new Error("Gmail session expired. Click Sync again.");
  }
  if (!r.ok) throw new Error(`Gmail API error ${r.status}`);
  return r.json() as Promise<T>;
}

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
  headers?: { name: string; value: string }[];
}

function extractBody(p: GmailPart): string {
  const plain: string[] = [];
  const html: string[] = [];
  const walk = (x: GmailPart) => {
    if (x.mimeType === "text/plain" && x.body?.data) plain.push(decodeBase64Url(x.body.data));
    else if (x.mimeType === "text/html" && x.body?.data) html.push(decodeBase64Url(x.body.data));
    x.parts?.forEach(walk);
  };
  walk(p);
  return (plain.join("\n") || htmlToText(html.join("\n"))).slice(0, 8000);
}

async function fetchMessage(token: string, id: string): Promise<EmailLite> {
  const m = await gmail<{ id: string; internalDate: string; payload: GmailPart }>(token, `/messages/${id}?format=full`);
  const h = (n: string) => m.payload.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? "";
  return { id: m.id, from: h("from"), subject: h("subject"), body: extractBody(m.payload), date: Number(m.internalDate) };
}

const CLASSIFY_SCHEMA: JsonSchema = {
  type: "object",
  properties: { label: { type: "string", enum: ["applied", "rejection", "interview", "assessment", "offer", "other"] } },
  required: ["label"],
};
const CLASSIFY_SYSTEM = `Classify a job-application email from a company or applicant tracking system.
applied = confirmation the application was received. rejection = not moving forward. interview = invitation/scheduling of an interview or recruiter call.
assessment = coding test, take-home or online assessment. offer = job offer. other = anything else (newsletters, job alerts, marketing).`;

async function classify(e: EmailLite, nanoOk: { v: boolean }): Promise<Pick<SyncItem, "label" | "method" | "meta">> {
  if (nanoOk.v) {
    try {
      const res = await runAI<{ label: EmailLabel }>({
        task: "classify_email",
        system: rcPrompt("classify_email", CLASSIFY_SYSTEM),
        prompt: `From: ${e.from}\nSubject: ${e.subject}\n\n${e.body.slice(0, 3000)}`,
        schema: CLASSIFY_SCHEMA,
        onDeviceOnly: true, // never the cloud, regardless of Private mode
      });
      return { label: res.data.label, method: "on_device_ai", meta: res };
    } catch (err) {
      if (err instanceof OnDeviceUnavailableError) nanoOk.v = false;
    }
  }
  return { label: classifyByRules(e).label, method: "on_device_rules" };
}

function guessCompany(from: string): string {
  const name = from.replace(/<.*>/, "").replace(/["']/g, "").trim();
  const cleaned = name.replace(/\b(recruiting|careers|talent( acquisition)?|hiring( team)?|jobs|team|no[- ]?reply|via .*)\b/gi, "").replace(/[|@-]+$/, "").trim();
  if (cleaned.length >= 2) return cleaned;
  const d = from.match(/@([a-z0-9-]+)\./i)?.[1] ?? "";
  return d.charAt(0).toUpperCase() + d.slice(1);
}

const stateRef = () => doc(getFirebase().db, "users", uid(), "private", "gmail");

export async function lastSyncAt(): Promise<number | null> {
  const s = await getDoc(stateRef());
  return (s.data()?.lastSyncAt as number) ?? null;
}

export async function syncGmail(apps: Application[], opts: { interactive: boolean; days?: number }): Promise<SyncResult> {
  const token = await gmailToken(opts.interactive);
  const stateSnap = await getDoc(stateRef());
  const processed: string[] = (stateSnap.data()?.processedIds as string[]) ?? [];
  const done = new Set(processed);

  const q = gmailQuery(opts.days ?? 45, [...new Set(apps.map((a) => a.company))]);
  const list = await gmail<{ messages?: { id: string }[] }>(token, `/messages?maxResults=${MAX_MESSAGES}&q=${encodeURIComponent(q)}`);
  const ids = (list.messages ?? []).map((m) => m.id).filter((id) => !done.has(id));

  // Oldest first so status history is built in order.
  const emails = (await Promise.all(ids.map((id) => fetchMessage(token, id)))).sort((a, b) => a.date - b.date);
  const nanoOk = { v: true };
  const items: SyncItem[] = [];
  const working = new Map(apps.map((a) => [a.id, a]));
  let updated = 0;

  for (const e of emails) {
    const c = await classify(e, nanoOk);
    const item: SyncItem = { messageId: e.id, subject: e.subject, from: e.from, date: e.date, changed: false, ...c };
    if (c.label !== "other") {
      const app = matchEmailToApplication(e, [...working.values()]);
      if (app) {
        const to = LABEL_TO_STATUS[c.label];
        const domain = e.from.match(/@([a-z0-9.-]+)/i)?.[1] ?? "email";
        const next = transition(app, to, "gmail", e.date, `email from ${domain}`);
        if (next !== app) {
          await setStatus(app.id, to, "gmail", `email from ${domain}`, e.date);
          working.set(app.id, next);
          item.changed = true;
          updated++;
        }
        item.app = { id: app.id, company: app.company, title: app.title, status: next.status };
      } else {
        item.suggestion = { company: guessCompany(e.from) };
      }
    }
    items.push(item);
  }

  await setDoc(stateRef(), { processedIds: [...ids, ...processed].slice(0, MAX_PROCESSED), lastSyncAt: Date.now() }, { merge: true });
  return { items: items.reverse(), scanned: emails.length, updated, usedNano: nanoOk.v && emails.length > 0 };
}
