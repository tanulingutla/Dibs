import { useEffect, useState } from "react";
import { expandRoles, parseList, roleFamiliesFor, SENIORITY_EXCLUDES, type UserProfile } from "@earlybird/shared";
import { loadProfile, saveProfile } from "../data/profile";
import { useVault } from "../data/vault";
import { useCompanies } from "../data/radar";
import { sendTestAlert } from "../data/alerts";
import { auth } from "../firebase/auth";
import { Card, ErrorNote, SkeletonList, Spinner, Toggle } from "./common";
import { useNav, type Tab } from "./nav";

type FullProfile = UserProfile & { notify: boolean; notifyEmail: string };

const LEVELS: { id: UserProfile["seniority"]; label: string }[] = [
  { id: "intern", label: "Internship" },
  { id: "entry", label: "New grad / entry" },
  { id: "mid", label: "Mid-level" },
  { id: "senior", label: "Senior" },
  { id: "", label: "Any" },
];

/** What the user is looking for, and how they want to be alerted. Experience and companies live in their own tabs. */
export function Profile() {
  const [p, setP] = useState<FullProfile | null>(null);
  const [roles, setRoles] = useState("");
  const [locations, setLocations] = useState("");
  const [skills, setSkills] = useState("");
  const [excludes, setExcludes] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);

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

  if (!p) return error ? <ErrorNote error={error} /> : <SkeletonList rows={2} label="Loading profile" />;

  const roleList = parseList(roles);
  const extraRoles = expandRoles(roleList).filter((r) => !roleList.map((x) => x.toLowerCase()).includes(r.toLowerCase()));

  async function save(next: FullProfile) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await saveProfile(next);
      setP(next);
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const current = (): FullProfile => ({ ...p!, targetRoles: roleList, locations: parseList(locations), skills: parseList(skills), excludeTitles: parseList(excludes) });

  return (
    <>
      <GettingStarted hasRoles={p.targetRoles.length > 0} />

      <Card title="What you're looking for">
        <div className="form">
          <label className="field">
            <span>Roles</span>
            <input className="input" value={roles} onChange={(e) => setRoles(e.target.value)} placeholder="e.g. Software Engineer, Data Analyst" />
            <span className="small muted">
              Separate with commas. A job matches when its title contains one of these
              {roleFamiliesFor(roleList).length > 0 && extraRoles.length > 0 ? ` or a common synonym (${extraRoles.slice(0, 4).join(", ")}…)` : ""}.
            </span>
          </label>

          <div className="field">
            <span>Level</span>
            <div className="seg" role="group" aria-label="Level">
              {LEVELS.map((l) => (
                <button key={l.id || "any"} type="button" aria-pressed={p.seniority === l.id} onClick={() => setP({ ...p, seniority: l.id })}>
                  {l.label}
                </button>
              ))}
            </div>
            {SENIORITY_EXCLUDES[p.seniority].length > 0 && <span className="small muted">Hides titles with: {SENIORITY_EXCLUDES[p.seniority].join(", ")}</span>}
          </div>

          <label className="field">
            <span>Locations</span>
            <input className="input" value={locations} onChange={(e) => setLocations(e.target.value)} placeholder="e.g. Remote, New York" />
            <span className="small muted">Leave empty for anywhere.</span>
          </label>

          <label className="field">
            <span>Your skills</span>
            <input className="input" value={skills} onChange={(e) => setSkills(e.target.value)} placeholder="e.g. Python, SQL, React" />
            <span className="small muted">Fit scores count a skill as proven only when something in your Experience shows it.</span>
          </label>

          <label className="field">
            <span>Never show titles containing</span>
            <input className="input" value={excludes} onChange={(e) => setExcludes(e.target.value)} />
            <span className="small muted">"Not interested" on a job can add words here.</span>
          </label>

          <div className="field">
            <span>Work authorization</span>
            <Toggle
              checked={!!p.needsSponsorship}
              onChange={(v) => setP({ ...p, needsSponsorship: v })}
              label="I need visa sponsorship (hide jobs that say they don't sponsor)"
            />
          </div>

          <div className="row">
            <button className="btn btn--primary btn--sm" onClick={() => save(current())} disabled={busy || !roleList.length}>
              {busy && <Spinner label="Saving" />}
              Save
            </button>
            {!roleList.length && <span className="small muted">Add at least one role.</span>}
            {saved && <span className="small ok-text">Saved.</span>}
          </div>
          {error ? <ErrorNote error={error} /> : null}
        </div>
      </Card>

      <Card title="Email alerts">
        <div className="form">
          <Toggle
            checked={p.notify}
            onChange={(v) => {
              const next = { ...current(), notify: v };
              setP(next);
              if (roleList.length) void save(next);
            }}
            label="Email me new jobs that match"
          />
          {p.notify && (
            <>
              <p className="small muted">Sent to {auth().currentUser?.email}. Every email has a one-click unsubscribe link.</p>
              <div className="field">
                <span>Only email jobs where my fit is at least</span>
                <div className="seg" role="group" aria-label="Minimum fit">
                  {[0, 30, 50, 70].map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={(p.minMatch ?? 0) === m}
                      onClick={() => {
                        const next = { ...current(), minMatch: m };
                        setP(next);
                        if (roleList.length) void save(next);
                      }}
                    >
                      {m === 0 ? "Any" : `${m}%`}
                    </button>
                  ))}
                </div>
                <span className="small muted">Fit combines skills (required ones count double), years of experience and level.</span>
              </div>
              <TestAlert />
            </>
          )}
        </div>
      </Card>
    </>
  );
}

/** Shown only until the three setup steps are done; each step links to the tab where it happens. */
function GettingStarted({ hasRoles }: { hasRoles: boolean }) {
  const { go } = useNav();
  const vault = useVault();
  const companies = useCompanies();
  if (vault.loading || companies.loading) return null;
  const steps: { done: boolean; label: string; tab?: Tab; action?: string }[] = [
    { done: hasRoles, label: "Fill in what you're looking for below" },
    { done: vault.items.length > 0, label: "Add your experience: upload your resume, import GitHub repos, or type it in", tab: "vault", action: "Open Experience" },
    { done: companies.items.length > 0, label: "Add the companies you want to work at", tab: "radar", action: "Open Jobs" },
  ];
  if (steps.every((s) => s.done)) return null;
  return (
    <Card title="Getting started">
      <ol className="setup-steps">
        {steps.map((s, i) => (
          <li key={i} className={s.done ? "is-done" : ""}>
            <span className="setup-steps__dot" aria-hidden>
              {s.done ? "✓" : i + 1}
            </span>
            <span className="setup-steps__label">{s.label}</span>
            {!s.done && s.tab && (
              <button className="btn btn--sm" onClick={() => go(s.tab!)}>
                {s.action}
              </button>
            )}
          </li>
        ))}
      </ol>
    </Card>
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
            setMsg(`Sent to ${r.sentTo}: ${r.jobs} job${r.jobs === 1 ? "" : "s"}${r.resumes ? `, ${r.resumes} resume${r.resumes === 1 ? "" : "s"} attached` : " (add Experience to get resumes attached)"}.`);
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
