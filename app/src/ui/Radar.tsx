import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { detectFromUrl, formatAgo, parseList, parseUrlList, quickFit, splitUrlsAndNames, type RadarFilters, type VaultRecord } from "@earlybird/shared";
import { useVault } from "../data/vault";
import { loadProfile } from "../data/profile";
import {
  addCompanies,
  applyPlan,
  checkNow,
  dismissJob,
  loadRadarSettings,
  lookupCompanies,
  removeCompany,
  requestOrigins,
  saveRadarSettings,
  useCompanies,
  useJobs,
  type AddResult,
  type CheckResult,
  type Company,
  type Job,
  type RadarSettings,
} from "../data/radar";
import { trackJob } from "../data/applications";
import { scanCareersPage } from "../ai/pageScan";
import type { AiMeta } from "../ai/hybrid";
import { IS_EXTENSION } from "../config";
import { AiBadge } from "./AiBadge";
import { Card, Empty, ErrorNote, Spinner, Toggle } from "./common";
import { useNav } from "./nav";

/** The user's Vault + declared skills, for per-job fit on cards (same calculation as the alert email). */
const FitContext = createContext<{ records: VaultRecord[]; skills: string[] }>({ records: [], skills: [] });

export function Radar() {
  const vault = useVault();
  const [skills, setSkills] = useState<string[]>([]);
  useEffect(() => {
    loadProfile().then((p) => setSkills(p.skills)).catch(() => {});
  }, []);
  const fitData = useMemo(() => ({ records: vault.items, skills }), [vault.items, skills]);

  const companies = useCompanies();
  const jobs = useJobs();
  const [settings, setSettings] = useState<RadarSettings | null>(null);
  const [view, setView] = useState<"new" | "all">("new");
  const [checking, setChecking] = useState(false);
  const [checkResults, setCheckResults] = useState<CheckResult[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const { jobId: focusId } = useNav();

  useEffect(() => {
    loadRadarSettings().then(setSettings).catch(setError);
  }, []);

  // Baseline any company that has never been checked (e.g. added by demo data or on another device),
  // once per session, so its open roles show up without waiting for the server poller.
  const [baselined] = useState(() => new Set<string>());
  useEffect(() => {
    if (!settings) return;
    const todo = companies.items.filter((c) => !c.lastPolledAt && !c.lastError && !baselined.has(c.id));
    if (!todo.length) return;
    todo.forEach((c) => baselined.add(c.id));
    checkNow(todo, settings.filters).catch(setError);
  }, [settings, companies.items, baselined]);

  const newJobs = jobs.items.filter((j) => j.isNew);
  const shown = view === "new" ? newJobs : jobs.items;
  const sorted = useMemo(
    () => [...shown].sort((a, b) => (b.postedAt ?? b.firstSeenAt) - (a.postedAt ?? a.firstSeenAt)),
    [shown],
  );
  const focused = focusId ? jobs.items.find((j) => j.id === focusId) : undefined;

  async function runCheck(rematch = false) {
    if (!settings) return;
    setChecking(true);
    setError(null);
    try {
      setCheckResults(await checkNow(companies.items, settings.filters, { rematch }));
    } catch (e) {
      setError(e);
    } finally {
      setChecking(false);
    }
  }

  const lastPolled = Math.max(0, ...companies.items.map((c) => c.lastPolledAt ?? 0));

  return (
    <FitContext.Provider value={fitData}>
      {focused && <FocusedJob job={focused} />}

      <Card
        title="Job radar"
        aside={
          companies.items.length > 0 && (
            <button className="btn btn--sm" onClick={() => runCheck(false)} disabled={checking || !settings}>
              {checking ? <Spinner label="Checking" /> : "↻"} Check now
            </button>
          )
        }
      >
        <p className="muted small">
          {companies.items.length
            ? `Watching ${companies.items.length} compan${companies.items.length === 1 ? "y" : "ies"} via their official job feeds. The server checks every 2 minutes and emails you new matches.${lastPolled ? ` Last check ${formatAgo(lastPolled, Date.now()).replace("posted ", "")}.` : ""}`
            : "Add the companies you want to work at. Earlybird watches their official job feeds and alerts you within minutes of a new posting."}
        </p>
        {checkResults && <CheckSummary results={checkResults} onClose={() => setCheckResults(null)} />}
        {error ? <ErrorNote error={error} /> : null}
        {jobs.items.length > 0 && (
          <div className="seg" role="group" aria-label="Which jobs">
            <button aria-pressed={view === "new"} onClick={() => setView("new")}>
              New since you started <span className="filter__count">{newJobs.length}</span>
            </button>
            <button aria-pressed={view === "all"} onClick={() => setView("all")}>
              All open matches <span className="filter__count">{jobs.items.length}</span>
            </button>
          </div>
        )}
      </Card>

      {jobs.error ? (
        <ErrorNote error={jobs.error} />
      ) : jobs.loading || companies.loading ? (
        <div className="center center--short">
          <Spinner label="Loading jobs" />
        </div>
      ) : companies.items.length === 0 ? null : sorted.length === 0 ? (
        <Empty title={view === "new" ? "No new postings yet" : "No open roles match your filters"}>
          {view === "new"
            ? "Postings that appear after you added a company show up here (and in your inbox). Switch to “All open matches” to see current roles."
            : "Try widening your title or location filters below."}
        </Empty>
      ) : (
        <ul className="job-list">
          {sorted.map((j) => (
            <JobCard key={j.id} job={j} />
          ))}
        </ul>
      )}

      <Companies companies={companies.items} loading={companies.loading} filters={settings?.filters ?? null} />
      {settings && (
        <Filters
          settings={settings}
          onSaved={(s) => {
            setSettings(s);
            runCheckWith(s.filters);
          }}
        />
      )}
    </FitContext.Provider>
  );

  async function runCheckWith(filters: RadarFilters) {
    // After filters change, re-evaluate currently open roles against the new filters.
    setChecking(true);
    try {
      setCheckResults(await checkNow(companies.items, filters, { rematch: true }));
    } catch (e) {
      setError(e);
    } finally {
      setChecking(false);
    }
  }
}

function CheckSummary({ results, onClose }: { results: CheckResult[]; onClose: () => void }) {
  const newCount = results.reduce((s, r) => s + r.newCount, 0);
  const errors = results.filter((r) => r.error);
  return (
    <div className="note note--info" role="status">
      <span>
        {results.length === 0
          ? "Nothing to check here yet. Companies without a public feed are scanned with AI from the company list."
          : newCount
            ? `${newCount} new matching job${newCount === 1 ? "" : "s"} found.`
            : "Up to date: no new matching postings."}
        {errors.length > 0 && <span className="muted"> {errors.map((e) => `${e.company}: ${e.error}`).join(" · ")}</span>}
      </span>
      <button className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Dismiss">
        ✕
      </button>
    </div>
  );
}

// ---------------- job card + Apply flow ----------------

function JobCard({ job, highlight }: { job: Job; highlight?: boolean }) {
  const { go } = useNav();
  const [stage, setStage] = useState<"idle" | "confirm" | "saving" | "applied" | "tracked">("idle");
  const [error, setError] = useState<unknown>(null);
  const now = Date.now();
  const fitData = useContext(FitContext);
  const fit = useMemo(() => (fitData.records.length ? quickFit(job, fitData.records, fitData.skills) : null), [job, fitData]);

  async function track(status: "found" | "applied") {
    setStage("saving");
    setError(null);
    try {
      await trackJob(job, status);
      setStage(status === "applied" ? "applied" : "tracked");
    } catch (e) {
      setError(e);
      setStage("idle");
    }
  }

  return (
    <li className={`job ${highlight ? "job--focus" : ""}`}>
      <div className="job__head">
        <div className="job__titles">
          <a className="job__title" href={job.url} target="_blank" rel="noreferrer">
            {job.title}
          </a>
          <span className="job__company">
            {job.company}
            {job.location && <span className="muted"> · {job.location}</span>}
          </span>
        </div>
        {job.isNew && <span className="tag tag--new">New</span>}
      </div>
      <div className="job__meta">
        <span className={job.postedAt && now - job.postedAt < 3_600_000 ? "fresh" : ""}>{formatAgo(job.postedAt, now, job.postedAtPrecision)}</span>
        {job.source === "ai-scan" && <span className="chip chip--quiet">found by AI page scan</span>}
        {job.notifiedAt && <span className="muted">· emailed</span>}
      </div>
      {fit && fit.matchPct !== null && (
        <div className="fit-line">
          <strong className={fit.matchPct >= 60 ? "ok-text" : fit.matchPct >= 30 ? "warn-text" : "bad"}>{fit.matchPct}% match</strong>
          {fit.strengths.length > 0 && <span className="muted"> · strong: {fit.strengths.slice(0, 4).map((s) => s.skill).join(", ")}</span>}
          {fit.missing.length > 0 && <span className="muted"> · lacking: {fit.missing.slice(0, 4).join(", ")}</span>}
          {fit.unproven.length > 0 && <span className="muted"> · needs proof: {fit.unproven.slice(0, 3).join(", ")}</span>}
          {fit.yearsRequired !== null && <span className="muted"> · asks {fit.yearsRequired}+ yrs</span>}
          {fit.topRecords.length > 0 && <span className="muted"> · use {fit.topRecords.map((r) => r.title).join(", ")}</span>}
        </div>
      )}

      {stage === "confirm" ? (
        <div className="confirm" role="group" aria-label="Confirm application">
          <span>Did you submit the application?</span>
          <button className="btn btn--primary btn--sm" onClick={() => track("applied")}>
            Yes, mark Applied
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => setStage("idle")}>
            Not yet
          </button>
        </div>
      ) : stage === "applied" || stage === "tracked" ? (
        <div className="confirm confirm--done">
          {stage === "applied" ? "✓ Marked Applied in your tracker" : "✓ Added to your tracker as Found"}
          <button className="btn btn--ghost btn--sm" onClick={() => go("tracker")}>
            Open tracker
          </button>
        </div>
      ) : (
        <div className="row row--tight">
          <a
            className="btn btn--primary btn--sm"
            href={job.applyUrl}
            target="_blank"
            rel="noreferrer"
            onClick={() => setStage("confirm")}
            title="Opens the official application page"
          >
            Apply ↗
          </a>
          <button className="btn btn--sm" onClick={() => go("resume", job.id)}>
            Tailor resume
          </button>
          <button className="btn btn--sm" onClick={() => track("found")} disabled={stage === "saving"}>
            Track
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => dismissJob(job.id).catch(setError)} aria-label={`Dismiss ${job.title}`}>
            Dismiss
          </button>
        </div>
      )}
      {error ? <ErrorNote error={error} /> : null}
    </li>
  );
}

function FocusedJob({ job }: { job: Job }) {
  return (
    <div className="focus-wrap">
      <p className="small muted">From your alert</p>
      <ul className="job-list">
        <JobCard job={job} highlight />
      </ul>
    </div>
  );
}

// ---------------- companies ----------------

const ATS_LABEL: Record<string, string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday", custom: "No feed · AI scan" };

function Companies({ companies, loading, filters }: { companies: Company[]; loading: boolean; filters: RadarFilters | null }) {
  const [baselining, setBaselining] = useState(false);
  const [open, setOpen] = useState(companies.length === 0);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<AddResult[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tabChoices, setTabChoices] = useState<{ url: string; title: string; checked: boolean }[] | null>(null);
  const [notFound, setNotFound] = useState<string[]>([]);
  const [finding, setFinding] = useState(false);
  const parsed = useMemo(() => {
    const { urls, names } = splitUrlsAndNames(text);
    return { urls: parseUrlList(urls.join("\n")), names };
  }, [text]);
  const pending = parsed.urls.length + parsed.names.length;

  useEffect(() => {
    if (!loading && companies.length === 0) setOpen(true);
  }, [loading, companies.length]);

  async function add(urls: string[], names: string[] = []) {
    if (!urls.length && !names.length) return;
    setBusy(true);
    setError(null);
    setNotFound([]);
    try {
      // Company names: find each official job board (Greenhouse / Ashby / Lever) automatically.
      const displayNames: Record<string, string> = {};
      let missing: string[] = [];
      if (names.length) {
        setFinding(true);
        const found = await lookupCompanies(names).finally(() => setFinding(false));
        for (const f of found) {
          if (!f.careersUrl) continue;
          displayNames[f.careersUrl] = f.name;
          urls.push(f.careersUrl);
        }
        missing = found.filter((f) => !f.careersUrl).map((f) => f.name);
        setNotFound(missing);
      }
      if (!urls.length) {
        setText(missing.join("\n"));
        return;
      }
      // Extension: ask once for permission to read non-ATS careers pages (to find embedded boards).
      const unknown = urls.filter((u) => !detectFromUrl(u));
      if (unknown.length) await requestOrigins(unknown);
      const res = await addCompanies(urls, companies, displayNames);
      setResults(res);
      setText(missing.join("\n"));
      setTabChoices(null);
      // Run the first (baseline) check right away in the browser so open roles show up instantly;
      // the Cloud Function does the same server-side and takes over the 2-minute schedule.
      const fresh = res.flatMap((r) => (r.company ? [r.company] : []));
      if (fresh.length && filters) {
        setBaselining(true);
        checkNow(fresh, filters).finally(() => setBaselining(false));
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function importTabs() {
    setError(null);
    try {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const choices = tabs
        .filter((t) => t.url && /^https?:/.test(t.url))
        .map((t) => ({
          url: t.url!,
          title: t.title ?? t.url!,
          checked: !!detectFromUrl(t.url!) || /career|jobs?\b|hiring|join/i.test(`${t.url} ${t.title}`),
        }));
      if (!choices.length) throw new Error("No web pages are open in this window.");
      setTabChoices(choices);
    } catch (e) {
      setError(e);
    }
  }

  return (
    <Card
      title={`Companies${companies.length ? ` (${companies.length})` : ""}`}
      aside={
        <button className="btn btn--ghost btn--sm" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Hide" : "Manage"}
        </button>
      }
    >
      {open && (
        <>
          <label className="field">
            <span>Company names or career page links, one per line</span>
            <textarea
              className="input textarea textarea--sm"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={"Stripe\nFigma\nhttps://jobs.lever.co/palantir\nhttps://careers.example.com"}
            />
          </label>
          <div className="row">
            <button className="btn btn--primary btn--sm" disabled={busy || !pending} onClick={() => add([...parsed.urls], parsed.names)}>
              {busy && <Spinner label="Adding" />}
              {finding ? "Finding job boards…" : `Add ${pending || ""}`}
            </button>
            {IS_EXTENSION && (
              <button className="btn btn--sm" onClick={importTabs} disabled={busy}>
                Import open tabs
              </button>
            )}
          </div>
          {tabChoices && (
            <div className="tab-choices">
              <p className="small muted">Pick the careers pages to watch:</p>
              {tabChoices.map((c, i) => (
                <label key={c.url} className="check">
                  <input
                    type="checkbox"
                    checked={c.checked}
                    onChange={(e) => setTabChoices(tabChoices.map((x, j) => (j === i ? { ...x, checked: e.target.checked } : x)))}
                  />
                  <span className="check__text">
                    {c.title}
                    <span className="muted small"> {new URL(c.url).host}</span>
                  </span>
                </label>
              ))}
              <div className="row">
                <button
                  className="btn btn--primary btn--sm"
                  disabled={busy || !tabChoices.some((c) => c.checked)}
                  onClick={() => add(tabChoices.filter((c) => c.checked).map((c) => c.url))}
                >
                  Add selected
                </button>
                <button className="btn btn--ghost btn--sm" onClick={() => setTabChoices(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          {results && <AddSummary results={results} />}
          {notFound.length > 0 && (
            <p className="small note note--warn" role="status">
              Couldn't find an official job board for <strong>{notFound.join(", ")}</strong>. Paste the company's careers page link
              instead (for example careers.company.com) and Earlybird will detect its job system from the page.
            </p>
          )}
          {baselining && (
            <p className="small muted" role="status">
              <Spinner label="Checking" /> Fetching current openings…
            </p>
          )}
          {error ? <ErrorNote error={error} /> : null}
        </>
      )}
      {companies.length > 0 && (
        <ul className="company-list">
          {companies.map((c) => (
            <CompanyRow key={c.id} c={c} filters={filters} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function AddSummary({ results }: { results: AddResult[] }) {
  const added = results.filter((r) => r.outcome === "added");
  const dup = results.filter((r) => r.outcome === "duplicate").length;
  const bad = results.filter((r) => r.outcome === "invalid").length;
  return (
    <p className="small muted" role="status">
      Added {added.length}
      {added.length > 0 && ` (${added.map((a) => `${a.name}: ${a.ats === "pending" ? "detecting…" : ATS_LABEL[a.ats!]}`).join(", ")})`}
      {dup > 0 && ` · ${dup} already watched`}
      {bad > 0 && ` · ${bad} invalid`}
      {added.length > 0 && ". The first check runs now and stores currently open matching roles."}
    </p>
  );
}

function CompanyRow({ c, filters }: { c: Company; filters: RadarFilters | null }) {
  const [scanning, setScanning] = useState(false);
  const [scanMeta, setScanMeta] = useState<(AiMeta & { found: number }) | null>(null);
  const [error, setError] = useState<unknown>(null);
  const isCustom = c.status === "custom" || c.ats?.kind === "custom";

  async function scan() {
    if (!filters) return;
    setScanning(true);
    setError(null);
    try {
      if (!(await requestOrigins([c.careersUrl]))) throw new Error("Permission to read that site was declined.");
      const { jobs, meta } = await scanCareersPage(c.careersUrl);
      await applyPlan(c, jobs, filters, { source: "ai-scan" });
      setScanMeta({ ...meta, found: jobs.length });
    } catch (e) {
      setError(e);
    } finally {
      setScanning(false);
    }
  }

  return (
    <li className="company">
      <div className="company__main">
        <div className="company__name">
          <a href={c.careersUrl} target="_blank" rel="noreferrer">
            {c.name}
          </a>
          <span className={`chip chip--quiet ${c.status === "error" ? "chip--bad" : ""}`}>
            {c.status === "pending" ? "Detecting…" : c.status === "error" ? "Feed not found" : ATS_LABEL[c.ats?.kind ?? "custom"]}
          </span>
        </div>
        <div className="small muted">
          {c.lastPolledAt ? `${c.jobCount} open roles · checked ${formatAgo(c.lastPolledAt, Date.now()).replace("posted ", "")}` : isCustom ? "Not scanned yet" : "Waiting for first check"}
          {c.lastError && <span className="bad"> · {c.lastError}</span>}
        </div>
        {scanMeta && (
          <div className="small row row--tight">
            <AiBadge meta={scanMeta} /> found {scanMeta.found} posting{scanMeta.found === 1 ? "" : "s"}
          </div>
        )}
        {error ? <ErrorNote error={error} /> : null}
      </div>
      <div className="company__actions">
        {isCustom && IS_EXTENSION && (
          <button className="btn btn--sm" onClick={scan} disabled={scanning} title="Read the careers page and extract job links with AI">
            {scanning ? <Spinner label="Scanning" /> : null}
            {scanning ? "Scanning…" : "Scan with AI"}
          </button>
        )}
        <button
          className="btn btn--ghost btn--sm"
          aria-label={`Stop watching ${c.name}`}
          onClick={() => confirm(`Stop watching ${c.name}?`) && removeCompany(c).catch(setError)}
        >
          Remove
        </button>
      </div>
    </li>
  );
}

// ---------------- filters ----------------

function Filters({ settings, onSaved }: { settings: RadarSettings; onSaved: (s: RadarSettings) => void }) {
  const [open, setOpen] = useState(false);
  const [titles, setTitles] = useState(settings.filters.titleKeywords.join(", "));
  const [exclude, setExclude] = useState(settings.filters.excludeKeywords.join(", "));
  const [locations, setLocations] = useState(settings.filters.locations.join(", "));
  const [notify, setNotify] = useState(settings.notify);
  const [email, setEmail] = useState(settings.notifyEmail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const s: RadarSettings = {
        filters: { titleKeywords: parseList(titles), excludeKeywords: parseList(exclude), locations: parseList(locations) },
        notify,
        notifyEmail: email.trim(),
      };
      await saveRadarSettings(s);
      onSaved(s);
      setOpen(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const summary = [
    settings.filters.titleKeywords.length ? `titles: ${settings.filters.titleKeywords.join(", ")}` : "any title",
    settings.filters.excludeKeywords.length ? `excluding ${settings.filters.excludeKeywords.join(", ")}` : "",
    settings.filters.locations.length ? `in ${settings.filters.locations.join(", ")}` : "anywhere",
    settings.notify ? `email alerts to ${settings.notifyEmail}` : "email alerts off",
  ].filter(Boolean);

  return (
    <Card
      title="Filters & alerts"
      aside={
        <button className="btn btn--ghost btn--sm" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Close" : "Edit"}
        </button>
      }
    >
      {!open ? (
        <p className="small muted">{summary.join(" · ")}</p>
      ) : (
        <div className="form">
          <div className="form__grid">
            <label className="field">
              <span>Title contains any of</span>
              <input className="input" value={titles} onChange={(e) => setTitles(e.target.value)} placeholder="engineer, developer, sre" />
            </label>
            <label className="field">
              <span>Exclude titles with</span>
              <input className="input" value={exclude} onChange={(e) => setExclude(e.target.value)} placeholder="senior, staff, manager" />
            </label>
            <label className="field">
              <span>Locations (any of)</span>
              <input className="input" value={locations} onChange={(e) => setLocations(e.target.value)} placeholder="remote, new york, sf" />
            </label>
            <label className="field">
              <span>Alert email</span>
              <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
          </div>
          <Toggle checked={notify} onChange={setNotify} label="Email me new matches" />
          {error ? <ErrorNote error={error} /> : null}
          <button className="btn btn--primary btn--sm" onClick={save} disabled={busy}>
            {busy && <Spinner label="Saving" />}
            Save filters
          </button>
        </div>
      )}
    </Card>
  );
}
