import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { sourceLines, type CheckedBullet, type VaultRecord } from "@earlybird/shared";
import { tailorResume, recheckEdited, type StepId, type StepUpdate, type TailorOutput } from "../ai/resume";
import type { AiMeta } from "../ai/hybrid";
import { getJob, useJobs, type Job } from "../data/radar";
import { addSkillEvidence, listResumes, loadHeader, saveResume, updateResume, useVault, type GapQuestion, type ResumeHeader, type SavedResume } from "../data/vault";
import { AiBadge } from "./AiBadge";
import { Card, Empty, ErrorNote, Spinner } from "./common";
import { useNav } from "./nav";
import { printResume, type PrintableResume } from "./resumePrint";

const STEPS: { id: StepId; label: string }[] = [
  { id: "extract", label: "Extract job skills" },
  { id: "score", label: "Score each Experience entry (separate calls)" },
  { id: "rank", label: "Rank & pick for one page (code)" },
  { id: "write", label: "Write bullets from source lines" },
  { id: "verify", label: "Verify every claim (code + AI)" },
  { id: "gaps", label: "Gap report" },
];

interface View {
  resumeId: string | null;
  jobId: string | null;
  jobTitle: string;
  company: string;
  required: string[];
  nice: string[];
  sections: SavedResume["sections"];
  bullets: CheckedBullet[];
  skills: string[];
  gaps: GapQuestion[];
  calls: AiMeta[];
}

export function Resume() {
  const { jobId: navJobId, go } = useNav();
  const vault = useVault();
  const jobs = useJobs();
  const [job, setJob] = useState<Job | null>(null);
  const [jd, setJd] = useState("");
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [steps, setSteps] = useState<Record<string, StepUpdate>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [view, setView] = useState<View | null>(null);
  const [recent, setRecent] = useState<SavedResume[]>([]);

  useEffect(() => {
    listResumes().then(setRecent).catch(() => {});
  }, [view?.resumeId]);

  // Deep link / "Tailor resume" from the radar.
  useEffect(() => {
    if (!navJobId) return;
    getJob(navJobId)
      .then((j) => j && pickJob(j))
      .catch(setError);
  }, [navJobId]);

  function pickJob(j: Job | null) {
    setJob(j);
    setTitle(j?.title ?? "");
    setCompany(j?.company ?? "");
    setJd(j?.description ?? "");
    setView(null);
  }

  async function run() {
    setRunning(true);
    setError(null);
    setSteps({});
    setView(null);
    try {
      const out: TailorOutput = await tailorResume(jd, vault.items, (u) => setSteps((s) => ({ ...s, [u.id]: u })));
      const v: View = {
        resumeId: null,
        jobId: job?.id ?? null,
        jobTitle: title || out.job.title,
        company: company || out.job.company,
        required: out.job.required_skills,
        nice: out.job.nice_to_have_skills,
        sections: {
          experience: out.selected.experience.map((r) => r.id),
          project: out.selected.project.map((r) => r.id),
          education: out.selected.education.map((r) => r.id),
        },
        bullets: out.bullets,
        skills: out.skills,
        gaps: out.gaps,
        calls: out.calls,
      };
      const resumeId = await saveResume(toSaved(v));
      setView({ ...v, resumeId });
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  }

  async function patch(p: Partial<View>) {
    if (!view) return;
    const next = { ...view, ...p };
    setView(next);
    if (next.resumeId) await updateResume(next.resumeId, { bullets: next.bullets, gaps: next.gaps, skills: next.skills }).catch(setError);
  }

  const jobsWithText = jobs.items.filter((j) => j.description.length > 200);

  if (vault.loading) return <div className="center center--short"><Spinner label="Loading" /></div>;
  if (!vault.items.length)
    return (
      <Empty
        title="Add your experience first"
        action={
          <button className="btn btn--primary btn--sm" onClick={() => go("vault")}>
            Open Experience
          </button>
        }
      >
        Resumes are built only from what you add there: upload your resume, import GitHub repos, or type it in.
      </Empty>
    );

  return (
    <>
      <Card title="Tailor an honest resume">
        <div className="form">
          <label className="field">
            <span>Job</span>
            <select
              className="input"
              value={job?.id ?? ""}
              onChange={(e) => pickJob(jobsWithText.find((j) => j.id === e.target.value) ?? null)}
            >
              <option value="">Paste a job description…</option>
              {job && !jobsWithText.some((j) => j.id === job.id) && <option value={job.id}>{job.title} · {job.company}</option>}
              {jobsWithText.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title} · {j.company}
                </option>
              ))}
            </select>
          </label>
          {!job && (
            <div className="form__grid">
              <label className="field">
                <span>Role</span>
                <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label className="field">
                <span>Company</span>
                <input className="input" value={company} onChange={(e) => setCompany(e.target.value)} />
              </label>
            </div>
          )}
          {(!job || job.description.length < 200) && (
            <label className="field">
              <span>{job ? "This posting's feed has no description: paste it here" : "Job description"}</span>
              <textarea className="input textarea" rows={7} value={jd} onChange={(e) => setJd(e.target.value)} />
            </label>
          )}
          {error ? <ErrorNote error={error} /> : null}
          <button className="btn btn--primary" onClick={run} disabled={running || jd.trim().length < 80}>
            {running && <Spinner label="Tailoring" />}
            {running ? "Tailoring…" : view ? "Regenerate" : "Tailor resume"}
          </button>
          {recent.length > 0 && !running && (
            <details className="small">
              <summary className="muted">Recent resumes ({recent.length})</summary>
              <ul className="plain-list">
                {recent.slice(0, 8).map((r) => (
                  <li key={r.id}>
                    <button className="link-btn" onClick={() => setView({ ...r, resumeId: r.id, calls: r.aiCalls as unknown as AiMeta[] })}>
                      {r.jobTitle} · {r.company}
                    </button>{" "}
                    <span className="muted">{new Date(r.createdAt).toLocaleDateString()}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </Card>

      {(running || Object.keys(steps).length > 0) && <Pipeline steps={steps} running={running} />}

      {view && (
        <>
          <GapReport view={view} records={vault.items} onChange={(gaps) => patch({ gaps })} />
          <ResumePreview view={view} records={vault.items} onBullets={(bullets) => patch({ bullets })} />
        </>
      )}
    </>
  );
}

function toSaved(v: View): Omit<SavedResume, "id"> {
  return {
    jobId: v.jobId,
    jobTitle: v.jobTitle,
    company: v.company,
    createdAt: Date.now(),
    required: v.required,
    nice: v.nice,
    sections: v.sections,
    bullets: v.bullets,
    skills: v.skills,
    gaps: v.gaps,
    aiCalls: v.calls.map((c) => ({ task: c.task, source: c.source, latencyMs: c.latencyMs })),
  };
}

// ---------------- pipeline progress ----------------

function Pipeline({ steps, running }: { steps: Record<string, StepUpdate>; running: boolean }) {
  const all = Object.values(steps).flatMap((s) => s.calls ?? []);
  const onDevice = all.filter((c) => c.source === "on_device").length;
  return (
    <Card title="How this resume was made" aside={all.length > 0 && <span className="small muted">{all.length} AI calls · {onDevice} on-device</span>}>
      <ol className="steps">
        {STEPS.map((s) => {
          const u = steps[s.id];
          return (
            <li key={s.id} className={`step step--${u?.status ?? (running ? "waiting" : "skipped")}`}>
              <span className="step__icon" aria-hidden>
                {u?.status === "done" ? "✓" : u?.status === "running" ? <Spinner label="Running" /> : u?.status === "error" ? "!" : "·"}
              </span>
              <span className="step__body">
                <span className="step__label">{s.label}</span>
                {u?.detail && <span className="small muted"> · {u.detail}</span>}
                {u?.calls && u.calls.length > 0 && <CallSummary calls={u.calls} />}
              </span>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

function CallSummary({ calls }: { calls: AiMeta[] }) {
  if (calls.length === 1) return <span className="step__badge"><AiBadge meta={calls[0]} /></span>;
  const groups = new Map<string, AiMeta[]>();
  calls.forEach((c) => groups.set(c.source, [...(groups.get(c.source) ?? []), c]));
  return (
    <span className="step__badge">
      {[...groups.entries()].map(([src, cs]) => (
        <AiBadge key={src} meta={{ source: cs[0].source, model: cs[0].model, latencyMs: Math.round(cs.reduce((a, c) => a + c.latencyMs, 0) / cs.length) }} label={`×${cs.length} avg`} />
      ))}
    </span>
  );
}

// ---------------- gap report ----------------

function GapReport({ view, records, onChange }: { view: View; records: VaultRecord[]; onChange: (g: GapQuestion[]) => void }) {
  const [error, setError] = useState<unknown>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const candidates = records.filter((r) => r.kind !== "education");
  if (!view.gaps.length)
    return (
      <Card title="Gap report">
        <p className="small ok-text">Every skill this job lists is backed by something in your Experience.</p>
      </Card>
    );

  async function answer(g: GapQuestion, a: "yes" | "no") {
    setError(null);
    try {
      if (a === "yes") {
        const rid = choice[g.skill] ?? g.recordId ?? candidates[0]?.id;
        if (!rid) throw new Error("Add something to your Experience first.");
        await addSkillEvidence(rid, g.skill);
        onChange(view.gaps.map((x) => (x.skill === g.skill ? { ...x, answer: "yes", recordId: rid } : x)));
      } else {
        onChange(view.gaps.map((x) => (x.skill === g.skill ? { ...x, answer: "no" } : x)));
      }
    } catch (e) {
      setError(e);
    }
  }

  const answeredYes = view.gaps.some((g) => g.answer === "yes");
  return (
    <Card title={`Gap report · ${view.gaps.length} missing skill${view.gaps.length === 1 ? "" : "s"}`}>
      <p className="small muted">
        These skills are in the job description but not in your Experience, so they are <strong>not</strong> on the resume. If you really used
        one, say where and it will be added to that record as evidence.
      </p>
      <ul className="gap-list">
        {view.gaps.map((g) => (
          <li key={g.skill} className={`gap gap--${g.answer ?? "open"}`}>
            <div>
              <span className="chip">{g.skill}</span> <span>{g.question}</span>
            </div>
            {g.answer === null ? (
              <div className="row row--tight">
                <select
                  className="status-select"
                  value={choice[g.skill] ?? g.recordId ?? candidates[0]?.id ?? ""}
                  onChange={(e) => setChoice({ ...choice, [g.skill]: e.target.value })}
                  aria-label={`Which record used ${g.skill}`}
                >
                  {candidates.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
                </select>
                <button className="btn btn--sm" onClick={() => answer(g, "yes")}>
                  Yes, I used it there
                </button>
                <button className="btn btn--ghost btn--sm" onClick={() => answer(g, "no")}>
                  No
                </button>
              </div>
            ) : (
              <span className="small muted">
                {g.answer === "yes" ? `✓ Added to "${records.find((r) => r.id === g.recordId)?.title ?? "record"}"` : "Noted as a real gap"}
              </span>
            )}
          </li>
        ))}
      </ul>
      {answeredYes && <p className="small">Click <strong>Regenerate</strong> above to include the new evidence.</p>}
      {error ? <ErrorNote error={error} /> : null}
    </Card>
  );
}

// ---------------- preview + bullet review ----------------

const PAGE_PX = 1056; // 11in at 96dpi
const PAGE_W = 816; // 8.5in

function ResumePreview({ view, records, onBullets }: { view: View; records: VaultRecord[]; onBullets: (b: CheckedBullet[]) => void }) {
  const [header, setHeader] = useState<ResumeHeader | null>(null);
  const [scale, setScale] = useState(1);
  const [overflow, setOverflow] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(records.map((r) => [r.id, r])), [records]);

  useEffect(() => {
    loadHeader().then(setHeader).catch(() => {});
  }, []);

  useLayoutEffect(() => {
    const fit = () => wrap.current && setScale(Math.min(1, wrap.current.clientWidth / PAGE_W));
    fit();
    const ro = new ResizeObserver(fit);
    if (wrap.current) ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (paper.current) setOverflow(paper.current.scrollHeight > PAGE_PX + 2);
  });

  const flagged = view.bullets.filter((b) => b.status === "flagged");
  const setBullet = (i: number, b: CheckedBullet | null) =>
    onBullets(b ? view.bullets.map((x, j) => (j === i ? b : x)) : view.bullets.filter((_, j) => j !== i));

  const printable: PrintableResume | null = header && {
    header,
    sections: (["experience", "project", "education"] as const).map((k) => ({
      kind: k,
      items: view.sections[k]
        .map((id) => byId.get(id))
        .filter((r): r is VaultRecord => !!r)
        .map((r) => ({ record: r, bullets: view.bullets.filter((b) => b.source_record_id === r.id && b.status !== "flagged").map((b) => b.text) })),
    })),
    skills: view.skills,
  };

  return (
    <Card
      title={`Resume · ${view.jobTitle}${view.company ? ` at ${view.company}` : ""}`}
      aside={
        <button className="btn btn--primary btn--sm" disabled={!printable} onClick={() => printable && printResume(printable, `${header?.name || "Resume"} - ${view.company}`)}>
          Export PDF
        </button>
      }
    >
      <div className="honesty-bar">
        <span className="ok-text">✓ {view.bullets.filter((b) => b.status !== "flagged").length} bullets verified against your Experience</span>
        {flagged.length > 0 && <span className="bad"> · {flagged.length} flagged (left out of the PDF until you fix them)</span>}
        {overflow && <span className="warn-text"> · Over one page: remove a bullet or two</span>}
      </div>

      {flagged.length > 0 && (
        <div className="flag-list">
          {view.bullets.map((b, i) => (b.status === "flagged" ? <BulletReview key={i} b={b} record={byId.get(b.source_record_id)} onChange={(nb) => setBullet(i, nb)} records={records} jdSkills={[...view.required, ...view.nice]} /> : null))}
        </div>
      )}

      <div className="paper-wrap" ref={wrap} style={{ height: Math.min(PAGE_PX, paper.current?.scrollHeight ?? PAGE_PX) * scale }}>
        <div className="paper" ref={paper} style={{ transform: `scale(${scale})` }}>
          {header && (
            <header className="paper__head">
              <h1>{header.name || "Your Name"}</h1>
              <p>{[header.email, header.phone, header.location, ...header.links].filter(Boolean).join("  ·  ")}</p>
            </header>
          )}
          {(["experience", "project", "education"] as const).map((k) => {
            const recs = view.sections[k].map((id) => byId.get(id)).filter((r): r is VaultRecord => !!r);
            if (!recs.length) return null;
            return (
              <section key={k} className="paper__section">
                <h2>{k === "experience" ? "Experience" : k === "project" ? "Projects" : "Education"}</h2>
                {recs.map((r) => (
                  <div key={r.id} className="paper__entry">
                    <div className="paper__entryhead">
                      <strong>{r.title}</strong>
                      {r.org && <span>{` · ${r.org}`}</span>}
                      <span className="paper__dates">{[r.start, r.end].filter(Boolean).join(" – ")}</span>
                    </div>
                    <ul>
                      {view.bullets.map((b, i) =>
                        b.source_record_id === r.id ? (
                          <PaperBullet key={i} b={b} record={r} onChange={(nb) => setBullet(i, nb)} records={records} jdSkills={[...view.required, ...view.nice]} />
                        ) : null,
                      )}
                    </ul>
                  </div>
                ))}
              </section>
            );
          })}
          {view.skills.length > 0 && (
            <section className="paper__section">
              <h2>Skills</h2>
              <p>{view.skills.join(", ")}</p>
            </section>
          )}
        </div>
      </div>
      <p className="small muted">
        Hover a bullet to see the Experience line it came from. Employers, titles and dates are copied from your records by code, never written by AI.
      </p>
    </Card>
  );
}

function PaperBullet(props: { b: CheckedBullet; record: VaultRecord; onChange: (b: CheckedBullet | null) => void; records: VaultRecord[]; jdSkills: string[] }) {
  const { b, record } = props;
  const src = b.source_line >= 0 ? sourceLines(record)[b.source_line] : undefined;
  return (
    <li className={`pb pb--${b.status}`} title={`Source (${record.title}): ${src ?? "whole record"}`}>
      {b.text}
      <span className="pb__src" aria-label={`source record ${b.source_record_id}`}>
        {b.status === "flagged" ? "⚑" : "✓"}
      </span>
    </li>
  );
}

function BulletReview({ b, record, onChange, records, jdSkills }: { b: CheckedBullet; record?: VaultRecord; onChange: (b: CheckedBullet | null) => void; records: VaultRecord[]; jdSkills: string[] }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(b.text);
  const src = record && b.source_line >= 0 ? sourceLines(record)[b.source_line] : undefined;
  return (
    <div className="flag">
      <p className="flag__text">⚑ {b.text}</p>
      <ul className="flag__issues">
        {b.issues.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
      {src && <p className="small muted">Your source line: “{src}”</p>}
      {editing ? (
        <>
          <textarea className="input textarea textarea--sm" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row row--tight">
            <button className="btn btn--sm btn--primary" onClick={() => (onChange(recheckEdited({ ...b, text }, records, jdSkills)), setEditing(false))}>
              Re-check
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <div className="row row--tight">
          {src && (
            <button className="btn btn--sm" onClick={() => onChange({ ...b, text: src, status: "verified", issues: [] })}>
              Use my original line
            </button>
          )}
          <button className="btn btn--sm" onClick={() => setEditing(true)}>
            Edit
          </button>
          <button className="btn btn--ghost btn--sm btn--danger" onClick={() => onChange(null)}>
            Remove
          </button>
        </div>
      )}
    </div>
  );
}
