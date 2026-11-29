import { useState } from "react";
import { extractJobSkills, type JobSkills } from "../ai/tasks";
import type { AiResult } from "../ai/hybrid";
import { AiBadge } from "./AiBadge";
import { Card, ErrorNote, Spinner } from "./common";

const SAMPLE = `Software Engineer, Backend at Acme Robotics (San Francisco or Remote US)
You will build services in Go and TypeScript on Kubernetes, own PostgreSQL schemas, and ship features end to end.
Requirements: 3+ years backend experience, Go or TypeScript, PostgreSQL, REST/gRPC APIs, CI/CD.
Nice to have: Kafka, Terraform, experience with robotics telemetry.`;

/** Step 1 demo: one hybrid AI call (JD -> structured skills) with an On-device / Cloud badge. */
export function JdQuickRead({ embedded = false }: { embedded?: boolean }) {
  const [jd, setJd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<AiResult<JobSkills> | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await extractJobSkills(jd || SAMPLE));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const body = (
    <>
      <p className="muted">Paste a posting and extract its title and skills. Runs on-device when Gemini Nano is available.</p>
      <textarea
        className="input textarea"
        rows={6}
        placeholder={SAMPLE}
        value={jd}
        onChange={(e) => setJd(e.target.value)}
        aria-label="Job description"
      />
      <div className="row">
        <button className="btn btn--primary" onClick={run} disabled={busy}>
          {busy ? <Spinner label="Extracting" /> : null}
          {busy ? "Extracting…" : jd ? "Extract skills" : "Try with sample"}
        </button>
      </div>
      {error ? <ErrorNote error={error} onRetry={run} /> : null}
      {result && !error && (
        <div className="result">
          <div className="result__title">
            <strong>{result.data.title || "Untitled role"}</strong>
            {result.data.company && <span className="muted"> · {result.data.company}</span>}
            <span className="chip chip--quiet">{result.data.seniority}</span>
          </div>
          <SkillList label="Required" skills={result.data.required_skills} />
          <SkillList label="Nice to have" skills={result.data.nice_to_have_skills} quiet />
        </div>
      )}
    </>
  );
  if (embedded)
    return (
      <>
        {result && <div className="row row--tight" style={{ marginBottom: 6 }}><AiBadge meta={result} /></div>}
        {body}
      </>
    );
  return (
    <Card title="Read a job description" aside={result && <AiBadge meta={result} />}>
      {body}
    </Card>
  );
}

function SkillList({ label, skills, quiet }: { label: string; skills: string[]; quiet?: boolean }) {
  if (!skills.length) return null;
  return (
    <div className="skill-list">
      <span className="skill-list__label">{label}</span>
      <div className="chips">
        {skills.map((s) => (
          <span key={s} className={`chip ${quiet ? "chip--quiet" : ""}`}>
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}
