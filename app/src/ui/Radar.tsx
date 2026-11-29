import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { detectFromUrl, formatAgo, parseList, parseUrlList, quickFit, splitUrlsAndNames, type RadarFilters, type VaultRecord } from "@earlybird/shared";
import { useVault } from "../data/vault";
import { excludeTitleWord, loadProfile } from "../data/profile";
import type { FitUser, QuickFit } from "@earlybird/shared";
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
  useFeedStatus,
  useJobs,
  type AddResult,
  type CheckResult,
  type Company,
  type FeedStatus,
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
const FitContext = createContext<{ records: VaultRecord[]; user: FitUser }>({ records: [], user: { skills: [] } });

export function Radar() {
  const vault = useVault();
  const [user, setUser] = useState<FitUser>({ skills: [] });
  useEffect(() => {
    loadProfile()
      .then((p) => setUser({ skills: p.skills, seniority: p.seniority, needsSponsorship: p.needsSponsorship }))
      .catch(() => {});
  }, []);
  const fitData = useMemo(() => ({ records: vault.items, user }), [vault.items, user]);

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

      <div className="radar-layout">
      <div className="radar-main">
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
      </div>

      <aside className="radar-side" aria-label="Companies and filters">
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
      </aside>
      </div>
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
  const fit = useMemo(() => quickFit(job, fitData.records, fitData.user), [job, fitData]);
  const [why, setWhy] = useState(false);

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
      {fitData.records.length > 0 && <FitSummary fit={fit} open={why} onToggle={() => setWhy(!why)} />}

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
          <NotInterested job={job} onError={setError} />
        </div>
      )}
      {error ? <ErrorNote error={error} /> : null}
    </li>
  );
}

const pctClass = (n: number) => (n >= 60 ? "ok-text" : n >= 30 ? "warn-text" : "bad");
const CHECK_ICON = { good: "✓", warn: "!", bad: "✕", info: "·" } as const;

/** One line of fit on the card, expandable to the full "why". Same numbers as the alert email. */
function FitSummary({ fit, open, onToggle }: { fit: QuickFit; open: boolean; onToggle: () => void }) {
  if (fit.overallPct === null && !fit.checks.length) return null;
  return (
    <div className="fit">
      <div className="fit__line">
        {fit.blocked ? (
          <strong className="bad">✕ {fit.blocked}</strong>
        ) : fit.overallPct !== null ? (
          <strong className={`fit__pct ${pctClass(fit.overallPct)}`}>{fit.overallPct}% fit</strong>
        ) : null}
        {fit.strengths.length > 0 && <span className="muted"> · strong in {fit.strengths.slice(0, 3).map((s) => s.skill).join(", ")}</span>}
        {fit.missing.length > 0 && <span className="muted"> · lacking {fit.missing.slice(0, 3).join(", ")}</span>}{" "}
        <button className="fit__why link-btn" onClick={onToggle} aria-expanded={open}>
          {open ? "Hide details" : "Why?"}
        </button>
      </div>
      {open && (
        <div className="fit__detail">
          <ul className="fit__checks">
            {fit.checks.map((c) => (
              <li key={c.label} className={`fit__check fit__check--${c.status}`}>
                <span aria-hidden>{CHECK_ICON[c.status]}</span> <strong>{c.label}</strong> {c.detail}
              </li>
            ))}
          </ul>
          {fit.required.length > 0 && (
            <p className="small">
              <span className="muted">Required: </span>
              {fit.required.map((s) => (
                <span key={s} className={`chip ${fit.covered.includes(s) ? "chip--ok" : fit.related.some((r) => r.skill === s) ? "chip--warn" : "chip--bad"}`}>{s}</span>
              ))}
            </p>
          )}
          {fit.preferred.length > 0 && (
            <p className="small">
              <span className="muted">Nice to have: </span>
              {fit.preferred.map((s) => (
                <span key={s} className={`chip ${fit.covered.includes(s) ? "chip--ok" : fit.related.some((r) => r.skill === s) ? "chip--warn" : "chip--quiet"}`}>{s}</span>
              ))}
            </p>
          )}
          {fit.strengths.length > 0 && (
            <p className="small"><span className="muted">Strong areas: </span>{fit.strengths.map((s) => `${s.skill}${s.proof.length ? ` (${s.proof.join(", ")})` : ""}`).join("; ")}</p>
          )}
          {fit.related.length > 0 && (
            <p className="small"><span className="muted">Close: </span>{fit.related.map((r) => `${r.skill} (you know ${r.via})`).join("; ")}</p>
          )}
          {fit.missing.length > 0 && <p className="small"><span className="muted">Lacking: </span>{fit.missing.join(", ")}</p>}
          {fit.unproven.length > 0 && <p className="small"><span className="muted">Needs proof in your Vault: </span>{fit.unproven.join(", ")}</p>}
          {fit.topRecords.length > 0 && <p className="small"><span className="muted">Put on your resume: </span>{fit.topRecords.map((r) => r.title).join(", ")}</p>}
          <p className="small muted">Read by {fit.analysis.source === "ai" ? "AI (Gemini) on the server" : "rules"} from the posting.</p>
        </div>
      )}
    </div>
  );
}

const REASONS: { id: NonNullable<Job["dismissReason"]>; label: string }[] = [
  { id: "role", label: "Wrong role" },
  { id: "level", label: "Wrong level" },
  { id: "location", label: "Wrong location" },
  { id: "skills", label: "Skills don't fit" },
  { id: "company", label: "Not this company" },
];
const STOP = new Set(["and", "or", "the", "of", "for", "in", "at", "to", "a", "an", "with", "&", "-", "remote", "hybrid", "i", "ii", "iii"]);

/** "Not interested" with a reason. Role/level reasons offer to hide similar titles from now on. */
function NotInterested({ job, onError }: { job: Job; onError: (e: unknown) => void }) {
  const { go } = useNav();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Job["dismissReason"]>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const words = [...new Set(job.title.toLowerCase().replace(/[(),/|:]+/g, " ").split(/s+/).filter((w) => w.length > 2 && !STOP.has(w)))].slice(0, 6);

  async function pick(r: NonNullable<Job["dismissReason"]>) {
    setReason(r);
    try {
      // Role/level: keep the card until the user picks words to hide (or just hides this one).
      if (r !== "role" && r !== "level") await dismissJob(job.id, r, 1500);
    } catch (e) {
      onError(e);
    }
  }

  if (!open)
    return (
      <button className="btn btn--ghost btn--sm" onClick={() => setOpen(true)} aria-label={`Not interested in ${job.title}`}>
        Not interested
      </button>
    );
  if (!reason)
    return (
      <span className="reasons" role="group" aria-label="Why not?">
        {REASONS.map((r) => (
          <button key={r.id} className="chip chip--btn" onClick={() => pick(r.id)}>
            {r.label}
          </button>
        ))}
      </span>
    );
  if (reason === "role" || reason === "level")
    return (
      <span className="reasons small">
        Hide titles with:{" "}
        {words.map((w) => (
          <button
            key={w}
            className="chip chip--btn"
            disabled={hidden.includes(w)}
            onClick={() => excludeTitleWord(w).then(() => setHidden([...hidden, w])).catch(onError)}
          >
            {hidden.includes(w) ? `✓ ${w}` : w}
          </button>
        ))}
        <button className="btn btn--ghost btn--sm" onClick={() => dismissJob(job.id, reason).catch(onError)}>
          {hidden.length ? "Done" : "Just hide this one"}
        </button>
      </span>
    );
  if (reason === "location") return <span className="small muted">Hidden. <button className="link-btn" onClick={() => go("profile")}>Set your locations</button></span>;
  if (reason === "skills") return <span className="small muted">Hidden. <button className="link-btn" onClick={() => go("profile")}>Raise your minimum match</button></span>;
  return <span className="small muted">Hidden. You can stop watching {job.company} in the company list below.</span>;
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

const ATS_LABEL: Record<string, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workday: "Workday",
  smartrecruiters: "SmartRecruiters",
  recruitee: "Recruitee",
  workable: "Workable",
  personio: "Personio",
  custom: "Careers page",
};

function Companies({ companies, loading, filters }: { companies: Company[]; loading: boolean; filters: RadarFilters | null }) {
  const feeds = useFeedStatus(companies);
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
            <CompanyRow key={c.id} c={c} filters={filters} feed={feeds[(c as Company & { feedId?: string }).feedId ?? ""]} />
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

function CompanyRow({ c, filters, feed }: { c: Company; filters: RadarFilters | null; feed?: FeedStatus }) {
  // The shared feed is polled for everyone; prefer its status when it's newer than this follow's.
  const polledAt = Math.max(feed?.lastPolledAt ?? 0, c.lastPolledAt ?? 0) || null;
  const lastError = feed && (feed.lastPolledAt ?? 0) >= (c.lastPolledAt ?? 0) ? feed.lastError : c.lastError;
  const jobCount = feed && (feed.lastPolledAt ?? 0) >= (c.lastPolledAt ?? 0) ? feed.jobCount : c.jobCount;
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
          {polledAt ? `${jobCount} open roles · checked ${formatAgo(polledAt, Date.now()).replace("posted ", "")}` : isCustom ? "Not scanned yet" : "Waiting for first check"}
          {lastError && <span className="bad"> · {lastError}</span>}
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
            <div className="field">
              <span>Alert email</span>
              <span className="small">{email || "your sign-in email"}</span>
            </div>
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
