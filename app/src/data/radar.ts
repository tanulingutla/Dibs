import { useEffect, useState } from "react";
import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  writeBatch,
  where,
} from "firebase/firestore";
import {
  companyNameFromRef,
  detectFromHtml,
  detectFromUrl,
  fetchFeed,
  hasFeed,
  parseList,
  MAX_POSTING_AGE_MS,
  planPoll,
  greenhouseJobsUrl,
  resolveCompanyByName,
  type AtsRef,
  type CompanyDoc,
  type FetchJson,
  type JobDoc,
  type NormalizedJob,
  type Probe,
  type RadarFilters,
} from "@earlybird/shared";
import { getFirebase } from "../firebase/app";
import { auth } from "../firebase/auth";
import { rcString } from "../firebase/remoteConfig";
import { IS_EXTENSION } from "../config";
import type { LiveList } from "./applications";

export type Company = CompanyDoc & { id: string };
export type Job = JobDoc & { id: string };

function uid(): string {
  const u = auth().currentUser;
  if (!u) throw new Error("Not signed in");
  return u.uid;
}
const db = () => getFirebase().db;
const companiesCol = () => collection(db(), "users", uid(), "companies");
const jobsCol = () => collection(db(), "users", uid(), "jobs");

// ---------------- live queries ----------------

function useLive<T>(make: () => ReturnType<typeof query>, deps: unknown[] = []): LiveList<T> {
  const [state, setState] = useState<LiveList<T>>({ items: [], loading: true, error: null });
  useEffect(() => {
    let unsub = () => {};
    try {
      unsub = onSnapshot(
        make(),
        (snap) => setState({ items: snap.docs.map((d) => ({ id: d.id, ...(d.data() as object) }) as T), loading: false, error: null }),
        (error) => setState((s) => ({ ...s, loading: false, error })),
      );
    } catch (e) {
      setState({ items: [], loading: false, error: e as Error });
    }
    return () => unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

export const useCompanies = () => useLive<Company>(() => query(companiesCol(), orderBy("addedAt", "desc")));
export const useJobs = () => useLive<Job>(() => query(jobsCol(), where("dismissed", "==", false), orderBy("firstSeenAt", "desc"), limit(300)));

// ---------------- filters / profile ----------------

export interface RadarSettings {
  filters: RadarFilters;
  notify: boolean;
  notifyEmail: string;
}

export function defaultFilters(): RadarFilters {
  return {
    titleKeywords: parseList(rcString("default_title_keywords")),
    excludeKeywords: [],
    locations: parseList(rcString("default_locations")),
  };
}

export async function loadRadarSettings(): Promise<RadarSettings> {
  const snap = await getDoc(doc(db(), "users", uid()));
  const d = snap.data() ?? {};
  return {
    filters: (d.filters as RadarFilters | undefined) ?? defaultFilters(),
    notify: d.notify !== false,
    notifyEmail: (d.notifyEmail as string) || (d.email as string) || auth().currentUser?.email || "",
  };
}

export async function saveRadarSettings(s: RadarSettings): Promise<void> {
  await setDoc(doc(db(), "users", uid()), { filters: s.filters, notify: s.notify, notifyEmail: auth().currentUser?.email ?? "" }, { merge: true });
}

// ---------------- adding companies ----------------

/** Fetch JSON directly from the ATS. The extension has host permissions; on the web Greenhouse/Lever/Ashby allow CORS. */
export const browserFetchJson: FetchJson = async (req) => {
  const res = await fetch(req.url, { method: req.method, body: req.body, headers: req.headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(req.url).host}`);
  return req.text ? res.text() : res.json();
};

/** Ask for permission to read these origins (extension only). Must run inside a click handler. */
export async function requestOrigins(urls: string[]): Promise<boolean> {
  if (!IS_EXTENSION || !urls.length) return true;
  const origins = [...new Set(urls.map((u) => `${new URL(u).origin}/*`))];
  try {
    return await chrome.permissions.request({ origins });
  } catch {
    return false;
  }
}

async function fetchPageHtml(url: string): Promise<string> {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.text()).slice(0, 2_000_000);
}

export interface AddResult {
  url: string;
  outcome: "added" | "duplicate" | "invalid";
  name?: string;
  ats?: AtsRef["kind"] | "pending";
  error?: string;
  company?: Company;
}

/**
 * Add companies from career URLs. ATS is detected from the URL, else (extension) by reading the
 * careers page for an embedded board; otherwise it is left "pending" for the server to resolve,
 * or marked "custom" for the AI page scan.
 */
export async function addCompanies(urls: string[], existing: Company[], displayNames: Record<string, string> = {}): Promise<AddResult[]> {
  const known = new Set(existing.map((c) => c.careersUrl.toLowerCase()));
  const knownFeeds = new Set(existing.filter((c) => c.ats).map((c) => `${c.ats!.kind}:${c.ats!.token}:${c.ats!.site ?? ""}`.toLowerCase()));
  const results: AddResult[] = [];

  for (const url of urls) {
    try {
      new URL(url);
    } catch {
      results.push({ url, outcome: "invalid", error: "Not a URL" });
      continue;
    }
    if (known.has(url.toLowerCase())) {
      results.push({ url, outcome: "duplicate" });
      continue;
    }

    let ats: AtsRef | null = detectFromUrl(url);
    let status: CompanyDoc["status"] = "pending";
    let lastError: string | null = null;
    if (!ats && IS_EXTENSION) {
      try {
        ats = detectFromHtml(await fetchPageHtml(url));
        if (!ats) {
          ats = { kind: "custom", token: url };
          status = "custom";
        }
      } catch (e) {
        lastError = `Couldn't read page: ${(e as Error).message}`;
      }
    }
    if (ats && hasFeed(ats)) status = "ok";
    if (ats && ats.kind === "workday" && !hasFeed(ats)) {
      ats = null;
      status = "pending";
    }

    const feedId = ats ? `${ats.kind}:${ats.token}:${ats.site ?? ""}`.toLowerCase() : "";
    if (feedId && knownFeeds.has(feedId)) {
      results.push({ url, outcome: "duplicate" });
      continue;
    }

    const company: CompanyDoc = {
      name: (displayNames[url] ?? companyNameFromRef(ats ?? { kind: "custom", token: url })).slice(0, 200),
      careersUrl: url,
      ats,
      status,
      seenIds: null,
      jobCount: 0,
      lastPolledAt: null,
      lastError,
      addedAt: Date.now(),
      lastScan: null,
    };
    const ref = doc(companiesCol());
    await setDoc(ref, company);
    known.add(url.toLowerCase());
    if (feedId) knownFeeds.add(feedId);
    results.push({ url, outcome: "added", name: company.name, ats: ats?.kind ?? "pending", company: { ...company, id: ref.id } });
  }
  return results;
}

export async function removeCompany(c: Company): Promise<void> {
  // Remove its stored jobs too, so the radar doesn't show orphans.
  const snap = await getDocs(query(jobsCol(), where("companyId", "==", c.id)));
  const batch = writeBatch(db());
  snap.docs.slice(0, 450).forEach((d) => batch.delete(d.ref));
  batch.delete(doc(companiesCol(), c.id));
  await batch.commit();
}

export async function renameCompany(c: Company, name: string) {
  await updateDoc(doc(companiesCol(), c.id), { name: name.trim().slice(0, 120) });
}

// ---------------- checking now (client-side poll, same logic as the Cloud Function) ----------------

export interface CheckResult {
  company: string;
  newCount: number;
  stored: number;
  error?: string;
}

/** Write a poll plan: update the company and create job docs that don't exist yet. */
export async function applyPlan(c: Company, jobs: NormalizedJob[], filters: RadarFilters, opts: { rematch?: boolean; source?: JobDoc["source"] } = {}) {
  const plan = planPoll(c.id, c, jobs, filters, Date.now(), { maxAgeMs: MAX_POSTING_AGE_MS, ...opts });
  const existing = new Set<string>();
  // Only check the ones we may write; Firestore "in" supports 30 ids per query.
  const ids = plan.upserts.map((u) => u.id);
  for (let i = 0; i < ids.length; i += 30) {
    const snap = await getDocs(query(jobsCol(), where(documentId(), "in", ids.slice(i, i + 30))));
    snap.docs.forEach((d) => existing.add(d.id));
  }
  const batch = writeBatch(db());
  batch.update(doc(companiesCol(), c.id), {
    seenIds: plan.seenIds,
    jobCount: plan.jobCount,
    lastPolledAt: Date.now(),
    lastError: null,
    status: c.ats?.kind === "custom" ? "custom" : "ok",
  });
  let stored = 0;
  for (const u of plan.upserts) {
    if (existing.has(u.id) || stored >= 400) continue;
    batch.set(doc(jobsCol(), u.id), u.job);
    stored++;
  }
  await batch.commit();
  return { newCount: plan.newMatches.length, stored };
}

export async function checkNow(companies: Company[], filters: RadarFilters, opts: { rematch?: boolean } = {}): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const pollable = companies.filter((c) => c.ats && hasFeed(c.ats) && c.status !== "error");
  await Promise.all(
    pollable.map(async (c) => {
      try {
        const jobs = await fetchFeed(c.ats!, browserFetchJson, Date.now());
        const r = await applyPlan(c, jobs, filters, opts);
        out.push({ company: c.name, ...r });
      } catch (e) {
        const msg = (e as Error).message;
        // On the web, Workday blocks CORS; the 5-minute server poller still covers it.
        const friendly = !IS_EXTENSION && c.ats?.kind === "workday" ? "Checked by the server every 2 min (Workday blocks browser requests)" : msg;
        out.push({ company: c.name, newCount: 0, stored: 0, error: friendly });
        if (IS_EXTENSION || c.ats?.kind !== "workday") await updateDoc(doc(companiesCol(), c.id), { lastError: msg, lastPolledAt: Date.now() });
      }
    }),
  );
  return out;
}

// ---------------- jobs ----------------

/** Hide a job, remembering why. Delay lets the card show its follow-up before disappearing. */
export async function dismissJob(id: string, reason: JobDoc["dismissReason"] = null, delayMs = 0) {
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  await updateDoc(doc(jobsCol(), id), { dismissed: true, dismissReason: reason });
}

export async function getJob(id: string): Promise<Job | null> {
  const snap = await getDoc(doc(jobsCol(), id));
  return snap.exists() ? ({ id: snap.id, ...(snap.data() as JobDoc) } as Job) : null;
}

// ---------------- shared feed status ----------------

export interface FeedStatus {
  lastPolledAt: number | null;
  lastError: string | null;
  jobCount: number;
}

/** Status of the shared feeds behind the user's companies (one board can be followed by many users). */
export function useFeedStatus(companies: Company[]): Record<string, FeedStatus> {
  const [status, setStatus] = useState<Record<string, FeedStatus>>({});
  const ids = [...new Set(companies.map((c) => (c as Company & { feedId?: string }).feedId).filter(Boolean) as string[])].sort().join(",");
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    const load = async () => {
      const out: Record<string, FeedStatus> = {};
      await Promise.all(
        ids.split(",").map(async (id) => {
          const s = await getDoc(doc(db(), "feeds", id)).catch(() => null);
          const d = s?.data();
          if (d) out[id] = { lastPolledAt: d.lastPolledAt ?? null, lastError: d.lastError ?? null, jobCount: d.jobCount ?? 0 };
        }),
      );
      if (alive) setStatus(out);
    };
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [ids]);
  return status;
}

// ---------------- adding companies by name ----------------

const browserProbe: Probe = async (req) => {
  const res = await fetch(req.url, { method: req.method, credentials: "omit" });
  return res.ok;
};

const countGreenhouse = async (slug: string) => {
  const res = await fetch(greenhouseJobsUrl(slug), { credentials: "omit" });
  return res.ok ? (((await res.json()) as { jobs?: unknown[] }).jobs?.length ?? 0) : 0;
};

export interface NameLookup {
  name: string;
  /** Official board URL when found; null means "paste the careers page link instead". */
  careersUrl: string | null;
}

/** Find each company's official job board from its name (Greenhouse / Ashby / Lever public APIs). */
export async function lookupCompanies(names: string[]): Promise<NameLookup[]> {
  return Promise.all(
    names.map(async (name) => {
      const hit = await resolveCompanyByName(name, browserProbe, countGreenhouse).catch(() => null);
      return { name, careersUrl: hit?.careersUrl ?? null };
    }),
  );
}
