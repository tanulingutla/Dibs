import { useEffect, useState } from "react";
import { isGrounded, type NewVaultRecord, type RecordKind, type VaultRecord, DEFAULT_RESUME_STYLE, formatResumeDate, styleSummary, type DateFormat, type ResumeStyle } from "@earlybird/shared";
import { deleteRecord, loadHeader, saveHeader, saveRecord, useVault, type ResumeHeader, saveResumeStyle, loadResumeStyle } from "../data/vault";
import { importFromResumeText, type ImportedRecord } from "../ai/resume";
import { readResumePdf } from "../data/importers";
import { GitHubImport } from "./GitHubImport";
import type { AiMeta } from "../ai/hybrid";
import { AiBadge } from "./AiBadge";
import { Card, Empty, ErrorNote, Spinner, SkeletonList, Toggle } from "./common";

const KIND_LABEL: Record<RecordKind, string> = { experience: "Experience", project: "Projects", education: "Education" };
const EMPTY: NewVaultRecord = {
  kind: "experience",
  title: "",
  org: "",
  location: "",
  start: "",
  end: "",
  stack: [],
  responsibilities: [],
  outcomes: [],
  links: [],
  summary: "",
};

export function Vault() {
  const vault = useVault();
  const [editing, setEditing] = useState<{ id?: string; rec: NewVaultRecord } | null>(null);
  const [importing, setImporting] = useState(false);
  const [github, setGithub] = useState(false);

  const groups = (["experience", "project", "education"] as RecordKind[]).map((k) => ({
    kind: k,
    items: vault.items.filter((r) => r.kind === k),
  }));

  return (
    <>
      <Card
        title="Add to your experience"
        aside={
          !editing && (
            <div className="row row--tight">
              <button className="btn btn--sm" onClick={() => setImporting(!importing)}>
                Upload resume
              </button>
              <button className="btn btn--sm" onClick={() => setGithub(!github)}>
                GitHub repos
              </button>
              <button className="btn btn--primary btn--sm" onClick={() => setEditing({ rec: { ...EMPTY } })}>
                + Add
              </button>
            </div>
          )
        }
      >
        <p className="muted small">Upload your resume, import GitHub repos, or add a job, project or degree yourself.</p>
      </Card>

      <HeaderCard />
      <StyleCard />
      {importing && !editing && <ImportCard onDone={() => setImporting(false)} />}
      {github && !editing && <GitHubImport onDone={() => setGithub(false)} />}
      {editing && <RecordForm initial={editing.rec} id={editing.id} onDone={() => setEditing(null)} />}

      {vault.error ? (
        <ErrorNote error={vault.error} />
      ) : vault.loading ? (
        <SkeletonList rows={3} label="Loading vault" />
      ) : vault.items.length === 0 && !editing ? (
        <Empty
          title="Your vault is empty"
          action={
            <div className="row" style={{ justifyContent: "center" }}>
              <button className="btn btn--primary" onClick={() => setEditing({ rec: { ...EMPTY } })}>
                Add a record
              </button>
              <button className="btn" onClick={() => setImporting(true)}>
                Import from my resume
              </button>
              <button className="btn" onClick={() => setGithub(true)}>
                Import GitHub repos
              </button>
            </div>
          }
        >
          Add jobs, internships, projects and education with the skills you used, what you did, and the results.
        </Empty>
      ) : (
        groups
          .filter((g) => g.items.length)
          .map((g) => (
            <section key={g.kind} className="vault-group">
              <h3 className="section-label">{KIND_LABEL[g.kind]}</h3>
              <ul className="app-list">
                {g.items.map((r) => (
                  <RecordRow key={r.id} r={r} onEdit={() => setEditing({ id: r.id, rec: r })} />
                ))}
              </ul>
            </section>
          ))
      )}
    </>
  );
}

function RecordRow({ r, onEdit }: { r: VaultRecord; onEdit: () => void }) {
  const [error, setError] = useState<unknown>(null);
  return (
    <li className="app">
      <div className="app__main">
        <div className="app__toggle" style={{ cursor: "default" }}>
          <span className="app__title">{r.title}</span>
          <span className="app__company">
            {[r.org, r.location].filter(Boolean).join(" · ")}
            {(r.start || r.end) && (
              <span className="muted">
                {r.org || r.location ? " · " : ""}
                {[r.start, r.end].filter(Boolean).join(" – ")}
              </span>
            )}
          </span>
          {r.stack.length > 0 && (
            <span className="chips" style={{ marginTop: 4 }}>
              {r.stack.slice(0, 10).map((s) => (
                <span key={s} className="chip chip--quiet">
                  {s}
                </span>
              ))}
            </span>
          )}
          {r.responsibilities.length + r.outcomes.length > 0 && (
            <span className="app__meta">
              {[plural(r.responsibilities.length, "responsibility", "responsibilities"), plural(r.outcomes.length, "outcome", "outcomes")].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>
        <div className="row row--tight">
          <button className="btn btn--sm" onClick={onEdit}>
            Edit
          </button>
          <button
            className="btn btn--ghost btn--sm btn--danger"
            onClick={() => confirm(`Delete "${r.title}"?`) && deleteRecord(r.id).catch(setError)}
          >
            Delete
          </button>
        </div>
      </div>
      {error ? <ErrorNote error={error} /> : null}
    </li>
  );
}

const plural = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : "");
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
const csv = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

function RecordForm({ initial, id, onDone }: { initial: NewVaultRecord; id?: string; onDone: () => void }) {
  const [kind, setKind] = useState<RecordKind>(initial.kind);
  const [title, setTitle] = useState(initial.title);
  const [org, setOrg] = useState(initial.org);
  const [location, setLocation] = useState(initial.location);
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [stack, setStack] = useState(initial.stack.join(", "));
  const [resp, setResp] = useState(initial.responsibilities.join("\n"));
  const [outcomes, setOutcomes] = useState(initial.outcomes.join("\n"));
  const [links, setLinks] = useState(initial.links.join("\n"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function save() {
    if (!title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await saveRecord(
        { kind, title, org, location, start, end, stack: csv(stack), responsibilities: lines(resp), outcomes: lines(outcomes), links: lines(links), summary: initial.summary },
        id,
      );
      onDone();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  const titleLabel = kind === "experience" ? "Role *" : kind === "project" ? "Project name *" : "Degree *";
  const orgLabel = kind === "experience" ? "Employer" : kind === "project" ? "Organization (optional)" : "School";

  return (
    <Card title={id ? "Edit record" : "New record"}>
      <div className="form">
        <div className="seg" role="group" aria-label="Record type">
          {(["experience", "project", "education"] as RecordKind[]).map((k) => (
            <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {KIND_LABEL[k].replace(/s$/, "")}
            </button>
          ))}
        </div>
        <div className="form__grid">
          <label className="field">
            <span>{titleLabel}</span>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus />
          </label>
          <label className="field">
            <span>{orgLabel}</span>
            <input className="input" value={org} onChange={(e) => setOrg(e.target.value)} maxLength={200} />
          </label>
          <label className="field">
            <span>Location</span>
            <input className="input" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={120} />
          </label>
          <label className="field">
            <span>Start (YYYY-MM)</span>
            <input className="input" value={start} onChange={(e) => setStart(e.target.value)} placeholder="2025-06" maxLength={10} />
          </label>
          <label className="field">
            <span>End (YYYY-MM or present)</span>
            <input className="input" value={end} onChange={(e) => setEnd(e.target.value)} placeholder="present" maxLength={10} />
          </label>
        </div>
        {kind !== "education" && (
          <>
            <label className="field">
              <span>Skills used (comma separated)</span>
              <input className="input" value={stack} onChange={(e) => setStack(e.target.value)} placeholder="e.g. Python, SQL" />
              <span className="small muted">Only skills you actually used here. Fit scores and resumes count a skill only where it's listed.</span>
            </label>
            <label className="field">
              <span>Responsibilities (one per line)</span>
              <textarea className="input textarea" value={resp} onChange={(e) => setResp(e.target.value)} placeholder="Built a REST API for fleet telemetry in Node.js" />
            </label>
            <label className="field">
              <span>Outcomes (one per line; only real numbers)</span>
              <textarea className="input textarea textarea--sm" value={outcomes} onChange={(e) => setOutcomes(e.target.value)} placeholder="Cut p95 latency from 800ms to 220ms" />
            </label>
          </>
        )}
        <label className="field">
          <span>Links (one per line)</span>
          <textarea className="input textarea textarea--sm" value={links} onChange={(e) => setLinks(e.target.value)} placeholder="https://github.com/you/project" />
        </label>
        {error ? <ErrorNote error={error} /> : null}
        <div className="row">
          <button className="btn btn--primary" onClick={save} disabled={busy || !title.trim()}>
            {busy && <Spinner label="Saving" />}
            Save record
          </button>
          <button className="btn btn--ghost" onClick={onDone} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </Card>
  );
}

function HeaderCard() {
  const [h, setH] = useState<ResumeHeader | null>(null);
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    loadHeader().then(setH).catch(setError);
  }, []);
  if (!h) return error ? <ErrorNote error={error} /> : null;
  const set = (k: keyof ResumeHeader, v: string) => setH({ ...h, [k]: k === "links" ? v.split("\n") : v });
  return (
    <Card
      title="Resume header"
      aside={
        <button className="btn btn--ghost btn--sm" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Close" : "Edit"}
        </button>
      }
    >
      {!open ? (
        <p className="small muted">{[h.name || "No name yet", h.email, h.phone, h.location].filter(Boolean).join(" · ")}</p>
      ) : (
        <div className="form">
          <div className="form__grid">
            {(["name", "email", "phone", "location"] as const).map((k) => (
              <label key={k} className="field">
                <span>{k[0].toUpperCase() + k.slice(1)}</span>
                <input className="input" value={h[k]} onChange={(e) => set(k, e.target.value)} />
              </label>
            ))}
          </div>
          <label className="field">
            <span>Links (one per line)</span>
            <textarea className="input textarea textarea--sm" value={h.links.join("\n")} onChange={(e) => set("links", e.target.value)} />
          </label>
          {error ? <ErrorNote error={error} /> : null}
          <button
            className="btn btn--primary btn--sm"
            onClick={() =>
              saveHeader(h)
                .then(() => {
                  setSaved(true);
                  setOpen(false);
                })
                .catch(setError)
            }
          >
            Save header
          </button>
        </div>
      )}
      {saved && !open && <p className="small ok-text">Saved.</p>}
    </Card>
  );
}

export function ImportCard({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<{ records: (ImportedRecord & { keep: boolean })[]; meta: AiMeta | null; aiError?: string } | null>(null);

  const [fileName, setFileName] = useState("");

  async function readPdf(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const { text: t, style } = await readResumePdf(file);
      await saveResumeStyle(style).catch(() => undefined);
      setText(t);
      setFileName(file.name);
      await run(t);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  async function run(source = text) {
    setBusy(true);
    setError(null);
    try {
      const r = await importFromResumeText(source, (l, s) => isGrounded(l, s));
      setResult({ ...r, records: r.records.map((x) => ({ ...x, keep: true })) });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function saveAll() {
    if (!result) return;
    setBusy(true);
    try {
      for (const r of result.records.filter((x) => x.keep)) {
        await saveRecord({ kind: r.kind, title: r.title, org: r.org, location: r.location, start: r.start, end: r.end, stack: r.stack, responsibilities: r.responsibilities.slice(0, 30), outcomes: r.outcomes.slice(0, 30), links: [], summary: "" });
      }
      onDone();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <Card
      title="Import from your resume"
      aside={result && (result.meta ? <AiBadge meta={result.meta} /> : <span className="chip chip--quiet">Read without AI</span>)}
    >
      {result && !result.meta && (
        <p className="small muted">AI wasn't available, so your resume was read by its headings and bullet points, word for word. Check the entries below.</p>
      )}
      {!result ? (
        <>
          <p className="muted small">
            Upload your resume PDF or paste it as text. AI splits it into records, copying your wording. Any line that isn't grounded in
            your text is dropped before you review. The PDF is read in your browser and never uploaded.
          </p>
          <label className="btn btn--sm file-btn">
            <input type="file" accept="application/pdf,.pdf" onChange={(e) => readPdf(e.target.files?.[0])} disabled={busy} hidden />
            {fileName ? `Read ${fileName}` : "Upload resume PDF"}
          </label>
          <p className="small muted">or paste the text:</p>
          <textarea className="input textarea" rows={8} value={text} onChange={(e) => setText(e.target.value)} aria-label="Resume text" />
          {error ? <ErrorNote error={error} /> : null}
          <div className="row">
            <button className="btn btn--primary btn--sm" onClick={() => run()} disabled={busy || text.trim().length < 40}>
              {busy && <Spinner label="Reading" />}
              {busy ? "Reading…" : "Structure it"}
            </button>
            <button className="btn btn--ghost btn--sm" onClick={onDone}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">Review before saving. Untick anything that's wrong; you can edit records afterwards.</p>
          <ul className="import-list">
            {result.records.map((r, i) => (
              <li key={i}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={r.keep}
                    onChange={(e) => setResult({ ...result, records: result.records.map((x, j) => (j === i ? { ...x, keep: e.target.checked } : x)) })}
                  />
                  <span className="check__text">
                    <strong>{r.title}</strong> {r.org && <span className="muted">· {r.org}</span>} <span className="chip chip--quiet">{r.kind}</span>
                    <span className="small muted">
                      {" "}
                      {r.responsibilities.length + r.outcomes.length} lines, {r.stack.length} skills
                      {r.dropped > 0 && ` · ${r.dropped} ungrounded item${r.dropped === 1 ? "" : "s"} dropped`}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {error ? <ErrorNote error={error} /> : null}
          <div className="row">
            <button className="btn btn--primary btn--sm" onClick={saveAll} disabled={busy || !result.records.some((r) => r.keep)}>
              Save {result.records.filter((r) => r.keep).length} records
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => setResult(null)}>
              Back
            </button>
          </div>
        </>
      )}
    </Card>
  );
}

/** The look of your own resume, used for every resume Dibs makes (preview, Export PDF, email attachments). */
function StyleCard() {
  const [style, setStyle] = useState<ResumeStyle | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    loadResumeStyle().then(setStyle).catch(() => setStyle(DEFAULT_RESUME_STYLE));
  }, []);
  if (!style) return null;
  const update = async (next: ResumeStyle) => {
    setStyle(next);
    setSaved(false);
    await saveResumeStyle(next);
    setSaved(true);
  };
  return (
    <Card title="Resume style">
      <p className="small">
        {style.source === "uploaded" ? "Matched to the resume you uploaded: " : "Default style. Upload your resume to match its look: "}
        <span className="muted">{styleSummary(style)}</span>
      </p>
      <div className="row row--tight">
        <div className="seg" role="group" aria-label="Date format">
          {(["Mon YYYY", "Month YYYY", "MM/YYYY", "YYYY"] as DateFormat[]).map((f) => (
            <button key={f} aria-pressed={style.dateFormat === f} onClick={() => update({ ...style, dateFormat: f })}>
              {formatResumeDate("2025-06", f)}
            </button>
          ))}
        </div>
        <Toggle checked={style.headingRule} onChange={(on) => update({ ...style, headingRule: on })} label="Line under headings" />
        <Toggle checked={style.serif} onChange={(on) => update({ ...style, serif: on })} label="Serif font" />
        {style.source === "uploaded" && (
          <button className="btn btn--ghost btn--sm" onClick={() => update({ ...DEFAULT_RESUME_STYLE })}>
            Use default style
          </button>
        )}
        {saved && <span className="small ok-text">Saved</span>}
      </div>
    </Card>
  );
}
