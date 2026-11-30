import { useEffect, useState } from "react";
import { expandRoles, parseList, roleFamiliesFor, SENIORITY_EXCLUDES, type UserProfile } from "@earlybird/shared";
import { loadProfile, saveProfile } from "../data/profile";
import { useVault } from "../data/vault";
import { useCompanies } from "../data/radar";
import { Card, ErrorNote, Spinner, Toggle } from "./common";
import { ImportCard } from "./Vault";
import { GitHubImport } from "./GitHubImport";
import { useNav } from "./nav";
import { auth } from "../firebase/auth";
import { sendTestAlert } from "../data/alerts";

type FullProfile = UserProfile & { notify: boolean; notifyEmail: string };

const SENIORITY: { id: UserProfile["seniority"]; label: string }[] = [
  { id: "intern", label: "Internship" },
  { id: "entry", label: "New grad / entry" },
  { id: "mid", label: "Mid-level" },
  { id: "senior", label: "Senior" },
  { id: "", label: "Any" },
];

/** Onboarding + profile: what you're looking for, your experience, your companies, and alerts. */
export function Profile() {
  const { go } = useNav();
  const vault = useVault();
  const companies = useCompanies();
  const [p, setP] = useState<FullProfile | null>(null);
  const [roles, setRoles] = useState("");
  const [locations, setLocations] = useState("");
  const [skills, setSkills] = useState("");
  const [excludes, setExcludes] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [importing, setImporting] = useState<"resume" | "github" | null>(null);

  useEffect(() => {
    loadProfile()
      .then((x) => {
        setP(x);
        setRoles(x.targetRoles.join(", "));
        setLocations(x.locations.join(", "));
        setSkills(x.skills.join(", "));
        setExcludes((x.excludeTitles ?? []).join(", "));
      })
      .catch(setError);
  }, []);

  if (!p) return error ? <ErrorNote error={error} /> : <div className="center center--short"><Spinner label="Loading profile" /></div>;

  const roleList = parseList(roles);
  const counts = {
    experience: vault.items.filter((r) => r.kind === "experience").length,
    project: vault.items.filter((r) => r.kind === "project").length,
    education: vault.items.filter((r) => r.kind === "education").length,
  };
  const steps = [
    { done: p.targetRoles.length > 0, label: "Tell Earlybird what you're looking for" },
    { done: vault.items.length > 0, label: "Add your resume, projects and experience" },
    { done: companies.items.length > 0, label: "Pick the companies to watch" },
  ];

  async function save() {
    if (!p) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const next: FullProfile = { ...p, targetRoles: roleList, locations: parseList(locations), skills: parseList(skills), excludeTitles: parseList(excludes) };
      await saveProfile(next);
      setP(next);
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Card title="Get set up">
        <ol className="setup-steps">
          {steps.map((s, i) => (
            <li key={i} className={s.done ? "is-done" : ""}>
              <span className="setup-steps__dot" aria-hidden>
                {s.done ? "✓" : i + 1}
              </span>
              {s.label}
            </li>
          ))}
        </ol>
        <p className="small muted">
          Earlybird checks your companies' official job boards every 2 minutes and emails you each new matching role with the
          apply link, which of your projects to use, and the skills you're missing.
        </p>
      </Card>

      <Card title="1 · What you're looking for">
        <div className="form">
          <label className="field">
            <span>Roles you're aiming for (comma separated)</span>
            <input
              className="input"
              value={roles}
              onChange={(e) => setRoles(e.target.value)}
              placeholder="software engineer, backend engineer, data scientist"
            />
            <span className="small muted">
              A job matches when its title contains any of these or a common synonym
              {roleFamiliesFor(roleList).length > 0 && (
                <> (also matching {expandRoles(roleList).filter((r) => !roleList.map((x) => x.toLowerCase()).includes(r.toLowerCase())).slice(0, 6).join(", ")}…)</>
              )}
              .
            </span>
          </label>
          <div className="field">
            <span>Level</span>
            <div className="seg" role="group" aria-label="Seniority">
              {SENIORITY.map((s) => (
                <button key={s.id || "any"} aria-pressed={p.seniority === s.id} onClick={() => setP({ ...p, seniority: s.id })}>
                  {s.label}
                </button>
              ))}
            </div>
            {SENIORITY_EXCLUDES[p.seniority].length > 0 && (
              <span className="small muted">Skips titles with: {SENIORITY_EXCLUDES[p.seniority].join(", ")}</span>
            )}
          </div>
          <label className="field">
            <span>Never show titles containing (comma separated)</span>
            <input className="input" value={excludes} onChange={(e) => setExcludes(e.target.value)} placeholder="frontend, sales, contract" />
            <span className="small muted">"Not interested" on a job can add words here for you.</span>
          </label>
          <label className="field">
            <span>Locations (comma separated; leave empty for anywhere)</span>
            <input className="input" value={locations} onChange={(e) => setLocations(e.target.value)} placeholder="Remote, New York, San Francisco" />
          </label>
          <label className="field">
            <span>Your skills (comma separated)</span>
            <input className="input" value={skills} onChange={(e) => setSkills(e.target.value)} placeholder="Python, React, PostgreSQL, AWS" />
            <span className="small muted">
              Skills only count on a resume when a project or job in your Vault shows them. Alerts tell you which ones still need proof.
            </span>
          </label>
          <div className="field">
            <span>Work authorization</span>
            <Toggle
              checked={!!p.needsSponsorship}
              onChange={(v) => setP({ ...p, needsSponsorship: v })}
              label="I need visa sponsorship (skip postings that say they don't sponsor)"
            />
          </div>
          <div className="field">
            <span>Only email me roles where I match at least</span>
            <div className="seg" role="group" aria-label="Minimum skill match">
              {[0, 30, 50, 70].map((m) => (
                <button key={m} aria-pressed={(p.minMatch ?? 0) === m} onClick={() => setP({ ...p, minMatch: m })}>
                  {m === 0 ? "Any match" : `${m}%`}
                </button>
              ))}
            </div>
            <span className="small muted">
              Match combines skills (required ones count double, related skills half), years of experience and level. Every email
              lists your strong areas and what you're lacking for each role.
            </span>
          </div>
          <div className="field">
            <span>Email alerts</span>
            <Toggle checked={p.notify} onChange={(v) => setP({ ...p, notify: v })} label="Email me new matching jobs" />
            {p.notify && <span className="small muted">Sent to {auth().currentUser?.email ?? "your sign-in email"}. Every email has a one-click unsubscribe link.</span>}
            {p.notify && <TestAlert />}
          </div>
          <div className="row">
            <button className="btn btn--primary btn--sm" onClick={save} disabled={busy || !roleList.length}>
              {busy && <Spinner label="Saving" />}
              Save
            </button>
            {saved && <span className="small ok-text">Saved. The radar now matches these roles.</span>}
          </div>
          {error ? <ErrorNote error={error} /> : null}
        </div>
      </Card>

      <Card
        title="2 · Your experience"
        aside={
          <button className="btn btn--ghost btn--sm" onClick={() => go("vault")}>
            Open Vault
          </button>
        }
      >
        <p className="small">
          {counts.experience} experience · {counts.project} projects · {counts.education} education
        </p>
        <p className="small muted">Resumes and job-fit are built only from these records, so add everything you've done.</p>
        <div className="row">
          <button className="btn btn--sm" onClick={() => setImporting(importing === "resume" ? null : "resume")}>
            Upload resume
          </button>
          <button className="btn btn--sm" onClick={() => setImporting(importing === "github" ? null : "github")}>
            Import GitHub repos
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => go("vault")}>
            Add manually
          </button>
        </div>
      </Card>
      {importing === "resume" && <ImportCard onDone={() => setImporting(null)} />}
      {importing === "github" && <GitHubImport onDone={() => setImporting(null)} />}

      <Card title="3 · Companies to watch">
        <p className="small">
          {companies.items.length
            ? `Watching ${companies.items.length}: ${companies.items.slice(0, 8).map((c) => c.name).join(", ")}${companies.items.length > 8 ? "…" : ""}`
            : "No companies yet."}
        </p>
        <p className="small muted">Type company names (like "Stripe") or paste careers page links. Earlybird finds the official job board.</p>
        <button className="btn btn--sm" onClick={() => go("radar")}>
          {companies.items.length ? "Manage companies" : "Add companies"}
        </button>
      </Card>
    </>
  );
}

function TestAlert() {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState<unknown>(null);
  return (
    <div className="row row--tight">
      <button
        className="btn btn--sm"
        disabled={state === "sending"}
        onClick={async () => {
          setState("sending");
          setError(null);
          try {
            const r = await sendTestAlert();
            setMsg(`Sent to ${r.sentTo} with ${r.jobs} job${r.jobs === 1 ? "" : "s"} from your radar. It usually arrives within a minute.`);
            setState("sent");
          } catch (e) {
            setError(e);
            setState("idle");
          }
        }}
      >
        {state === "sending" && <Spinner label="Sending" />}
        Send me a test alert
      </button>
      {state === "sent" && <span className="small ok-text">{msg}</span>}
      {error ? <ErrorNote error={error} /> : null}
    </div>
  );
}
