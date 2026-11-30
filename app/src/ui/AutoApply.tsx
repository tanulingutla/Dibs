import { useEffect, useState, type ReactNode } from "react";
import type { AutoApplyLog, AutoApplySettings } from "@earlybird/shared";
import { loadAutoApply, runAutoApplyNow, saveApplyAnswers, saveAutoApply, watchAutoApplyLog, type SavedAnswers } from "../data/autoapply";
import { auth } from "../firebase/auth";
import { IS_EXTENSION } from "../config";
import { Card, Empty, ErrorNote, SkeletonList, Spinner, Toggle } from "./common";
import { useNav } from "./nav";

const DECLINE = "Decline to self-identify";
const EEO_CHOICES: Record<keyof SavedAnswers["eeo"], { label: string; options: string[] }> = {
  gender: { label: "Gender", options: ["Male", "Female", "Non-binary"] },
  raceEthnicity: {
    label: "Race / ethnicity",
    options: ["American Indian or Alaska Native", "Asian", "Black or African American", "Native Hawaiian or Other Pacific Islander", "White", "Two or More Races"],
  },
  hispanicLatino: { label: "Hispanic or Latino", options: ["Yes", "No"] },
  veteran: { label: "Veteran status", options: ["I am not a protected veteran", "I identify as one or more of the classifications of protected veteran"] },
  disability: { label: "Disability", options: ["No, I do not have a disability", "Yes, I have a disability"] },
};

export function AutoApply() {
  const [settings, setSettings] = useState<AutoApplySettings | null>(null);
  const [answers, setAnswers] = useState<SavedAnswers | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    loadAutoApply()
      .then((r) => {
        setSettings(r.settings);
        setAnswers(r.answers);
      })
      .catch(setError);
  }, []);

  if (error) return <ErrorNote error={error} />;
  if (!settings || !answers) return <SkeletonList rows={3} label="Loading auto-apply" />;
  return (
    <>
      <SwitchCard settings={settings} onChange={setSettings} answersSaved={!!answers.phone} />
      <AnswersCard answers={answers} onSaved={setAnswers} />
      <ActivityCard />
    </>
  );
}

function SwitchCard({ settings, onChange, answersSaved }: { settings: AutoApplySettings; onChange: (s: AutoApplySettings) => void; answersSaved: boolean }) {
  const [consent, setConsent] = useState(!!settings.consentAt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [run, setRun] = useState<string>("");
  const verified = !!auth().currentUser?.emailVerified;

  async function save(next: AutoApplySettings) {
    setBusy(true);
    setError(null);
    try {
      await saveAutoApply(next);
      onChange(next);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function toggle(on: boolean) {
    const now = Date.now();
    void save(on ? { ...settings, enabled: true, enabledAt: now, consentAt: settings.consentAt ?? now } : { ...settings, enabled: false });
  }

  const blocked = !verified ? "Verify your email first." : !answersSaved ? "Save your answers below first (at least a phone number)." : !consent ? "Tick the box above first." : "";

  return (
    <Card
      title="Auto-apply"
      aside={
        <span className={`chip ${settings.enabled ? "chip--ok" : "chip--quiet"}`}>{settings.enabled ? "On" : "Off"}</span>
      }
    >
      <div className="form">
        <p className="small">
          When a new job matches your profile, Dibs fills in its application with your saved answers and a resume built from your
          Experience, submits it, and adds it to Applications. It runs in the Dibs Chrome extension while Chrome is open.
        </p>
        <ul className="plain-list small muted">
          <li>Works with Greenhouse, Lever and Ashby forms. Other job sites are skipped.</li>
          <li>Only jobs found after you turn it on, up to your daily limit.</li>
          <li>Questions your answers and Experience can't answer truthfully, CAPTCHAs, and form errors stop that job and show it below as "Needs you".</li>
        </ul>

        <label className="check">
          <input
            type="checkbox"
            checked={consent}
            disabled={settings.enabled}
            onChange={(e) => setConsent(e.target.checked)}
          />
          <span className="check__text small">
            I authorize Dibs to submit job applications on my behalf, using my saved answers, my Experience, and AI-written answers based
            only on them. I'm responsible for the applications sent.
          </span>
        </label>

        <Toggle checked={settings.enabled} onChange={(v) => (v && blocked ? setError(new Error(blocked)) : toggle(v))} label="Apply automatically" />
        {!settings.enabled && blocked && <span className="small muted">{blocked}</span>}

        <div className="form__grid">
          <label className="field">
            <span>Most applications per day</span>
            <input
              className="input"
              type="number"
              min={1}
              max={30}
              value={settings.dailyCap}
              onChange={(e) => onChange({ ...settings, dailyCap: Number(e.target.value) || 1 })}
              onBlur={() => void save(settings)}
            />
          </label>
          <div className="field">
            <span>Only jobs where my fit is at least</span>
            <div className="seg" role="group" aria-label="Minimum fit for auto-apply">
              {[0, 30, 50, 70].map((m) => (
                <button key={m} type="button" aria-pressed={settings.minFit === m} onClick={() => void save({ ...settings, minFit: m })}>
                  {m === 0 ? "Any" : `${m}%`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {settings.enabled && !IS_EXTENSION && (
          <p className="note note--info small">Install the Dibs extension and keep Chrome open: that's where applications are sent from.</p>
        )}
        {settings.enabled && IS_EXTENSION && (
          <div className="row">
            <button
              className="btn btn--sm"
              disabled={run === "running"}
              onClick={async () => {
                setRun("running");
                const r = await runAutoApplyNow().catch(() => null);
                setRun(r ? `Checked: ${r.applied} applied, ${r.needsYou} need you.` : "Checked. Nothing new to apply to (or a check was already running).");
              }}
            >
              {run === "running" && <Spinner label="Checking" />}
              Check now
            </button>
            {run && run !== "running" && <span className="small muted">{run}</span>}
            {!run && <span className="small muted">Checks every 3 minutes.</span>}
          </div>
        )}
        {busy && <Spinner label="Saving" />}
        {error ? <ErrorNote error={error} /> : null}
      </div>
    </Card>
  );
}

function AnswersCard({ answers, onSaved }: { answers: SavedAnswers; onSaved: (a: SavedAnswers) => void }) {
  const [a, setA] = useState(answers);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = <K extends keyof SavedAnswers>(k: K, v: SavedAnswers[K]) => {
    setSaved(false);
    setA({ ...a, [k]: v });
  };
  const text = (k: keyof SavedAnswers, label: string, placeholder = "", type = "text", hint?: ReactNode) => (
    <label className="field">
      <span>{label}</span>
      <input className="input" type={type} value={String(a[k] ?? "")} placeholder={placeholder} onChange={(e) => set(k, e.target.value as never)} />
      {hint && <span className="small muted">{hint}</span>}
    </label>
  );

  return (
    <Card title="Your answers for application forms">
      <div className="form">
        <p className="small muted">
          Saved once and reused on every form. Name and email come from your account; school and current employer from Experience if
          left empty. Sponsorship comes from your Profile.
        </p>
        <div className="form__grid">
          {text("phone", "Phone", "+1 555 010 0000", "tel")}
          {text("linkedin", "LinkedIn URL", "https://linkedin.com/in/…", "url")}
          {text("github", "GitHub URL", "https://github.com/…", "url")}
          {text("website", "Portfolio / website", "", "url")}
          {text("city", "City")}
          {text("state", "State / region")}
          {text("country", "Country")}
          {text("salaryExpectation", "Salary expectation", "Leave empty to skip")}
          {text("earliestStart", "Earliest start date", "e.g. Immediately, June 2027")}
          {text("howDidYouHear", "How did you hear about us")}
          {text("pronouns", "Pronouns", "Optional")}
          {text("currentCompany", "Current employer", "From Experience if empty")}
          {text("school", "School", "From Experience if empty")}
        </div>
        <Toggle checked={a.authorizedToWork} onChange={(v) => set("authorizedToWork", v)} label="I'm legally authorized to work in my country above" />
        <Toggle checked={a.willingToRelocate} onChange={(v) => set("willingToRelocate", v)} label="I'm willing to relocate" />

        <p className="section-label">Voluntary self-identification (US EEO)</p>
        <p className="small muted">Optional. Anything left as "Decline" is answered with the form's decline option. Employers can't use these answers to decide on your application.</p>
        <div className="form__grid">
          {(Object.keys(EEO_CHOICES) as (keyof SavedAnswers["eeo"])[]).map((k) => (
            <label className="field" key={k}>
              <span>{EEO_CHOICES[k].label}</span>
              <select className="input" value={a.eeo[k]} onChange={(e) => set("eeo", { ...a.eeo, [k]: e.target.value })}>
                <option value="">{DECLINE}</option>
                {EEO_CHOICES[k].options.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
          ))}
        </div>

        <div className="row">
          <button
            className="btn btn--primary btn--sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await saveApplyAnswers(a);
                onSaved(a);
                setSaved(true);
              } catch (e) {
                setError(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Spinner label="Saving" />}
            Save answers
          </button>
          {saved && <span className="small ok-text">Saved.</span>}
        </div>
        {error ? <ErrorNote error={error} /> : null}
      </div>
    </Card>
  );
}

const STATUS: Record<string, { label: string; cls: string }> = {
  applied: { label: "Applied", cls: "chip--ok" },
  in_progress: { label: "Applying…", cls: "chip--quiet" },
  needs_you: { label: "Needs you", cls: "chip--warn" },
  failed: { label: "Didn't work", cls: "chip--bad" },
  skipped: { label: "Skipped", cls: "chip--quiet" },
};

function ActivityCard() {
  const [rows, setRows] = useState<(AutoApplyLog & { id: string; applyUrl?: string })[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const { go } = useNav();
  useEffect(() => watchAutoApplyLog(setRows, setError), []);

  return (
    <Card title="Activity">
      {error ? (
        <ErrorNote error={error} />
      ) : !rows ? (
        <SkeletonList rows={2} label="Loading activity" />
      ) : !rows.length ? (
        <Empty title="Nothing yet">Applications Dibs sends, and jobs that need you, show up here.</Empty>
      ) : (
        <ul className="app-list">
          {rows.map((r) => {
            const s = STATUS[r.status] ?? STATUS.failed;
            return (
              <li className="app" key={r.id}>
                <div className="app__main">
                  <div className="app__toggle" style={{ cursor: "default" }}>
                    <span className="app__title">{r.title}</span>
                    <span className="app__company">{r.company}</span>
                    <span className="app__meta">
                      {new Date(r.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                      {r.reason && <span>· {r.reason}</span>}
                    </span>
                  </div>
                  <div className="row--tight row">
                    <span className={`chip ${s.cls}`}>{s.label}</span>
                    {r.status === "needs_you" && r.applyUrl && (
                      <a className="btn btn--sm" href={r.applyUrl} target="_blank" rel="noreferrer">
                        Open form ↗
                      </a>
                    )}
                    {r.status === "applied" && (
                      <button className="btn btn--ghost btn--sm" onClick={() => go("tracker")}>
                        Track
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
