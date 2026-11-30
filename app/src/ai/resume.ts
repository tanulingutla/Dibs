import {
  dedupeSkills,
  gapSkills,
  rankRecords,
  selectForOnePage,
  skillsLine,
  sourceLines,
  verifyBullet,
  ONE_PAGE,
  type CheckedBullet,
  type RecordScore,
  type VaultRecord,
  deslop,
  parseResumeText,
} from "@earlybird/shared";
import { rcPrompt } from "../firebase/remoteConfig";
import { runAI, type AiMeta, type JsonSchema } from "./hybrid";
import { extractJobSkills, type JobSkills } from "./tasks";
import type { GapQuestion } from "../data/vault";

/**
 * Honest tailoring pipeline. Small, single-purpose prompts so each one fits Gemini Nano:
 *  1. extract JD skills                      (1 call)
 *  2. score each Vault record separately     (1 call per record)
 *  3. rank + select for one page             (code)
 *  4. rewrite bullets per selected record    (1 call per record; model only sees that record)
 *  5. verify every bullet                    (code checks + 1 AI check per bullet)
 *  6. gap questions                          (code finds gaps; 1 call phrases questions)
 * Employers, titles and dates are copied from the record by code, never generated.
 */

export type StepId = "extract" | "score" | "rank" | "write" | "verify" | "gaps";

export interface StepUpdate {
  id: StepId;
  status: "running" | "done" | "error";
  detail?: string;
  calls?: AiMeta[];
}

export interface TailorOutput {
  job: JobSkills;
  jobMeta: AiMeta;
  selected: { experience: VaultRecord[]; project: VaultRecord[]; education: VaultRecord[] };
  ranked: ReturnType<typeof rankRecords>;
  bullets: CheckedBullet[];
  skills: string[];
  gaps: GapQuestion[];
  calls: AiMeta[];
}

// ---------- prompts / schemas ----------

const SCORE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    relevance: { type: "integer", minimum: 0, maximum: 10 },
    reason: { type: "string", maxLength: 200 },
  },
  required: ["relevance", "reason"],
};
const SCORE_SYSTEM = `You judge how relevant ONE candidate record is to ONE job. Score 0-10 (10 = directly relevant work).
Judge only from the record text. Give a one-sentence reason.`;

const BULLETS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    bullets: {
      type: "array",
      maxItems: 5,
      items: {
        type: "object",
        properties: {
          source_line: { type: "integer", description: "Number of the source line this bullet rewrites" },
          text: { type: "string", maxLength: 220 },
        },
        required: ["source_line", "text"],
      },
    },
  },
  required: ["bullets"],
};
const BULLETS_SYSTEM = `You write resume bullets for ONE record, using ONLY its numbered source lines.
Rules (strict):
- Each bullet rewrites exactly one source line; give its number in source_line.
- Start with a plain past-tense verb that says what the person did (built, wrote, fixed, designed, cut, led, shipped, tested). One line, max ~22 words.
- Do NOT add any technology, number, metric, percentage, date, team size, employer or outcome that is not in that source line or the record's stack.
- You may reorder words and name the target skills only if the record already contains them.
- If a line has no metric, do not invent one, and do not add a result clause ("…, improving X", "…, ensuring Y").
- Write like a careful engineer, not a marketer: concrete nouns, no adjectives the source doesn't use.
- Never use: leveraged, utilized, spearheaded, orchestrated, harnessed, fostered, synergy, cutting-edge, state-of-the-art, seamless, robust, innovative, dynamic, passionate, results-driven, world-class, best-in-class, various, successfully, effectively, "in order to", "a wide range of", "played a key role".
- No em dashes. No emoji.`;

const VERIFY_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    supported: { type: "boolean" },
    unsupported_claims: { type: "array", items: { type: "string", maxLength: 120 }, maxItems: 5 },
  },
  required: ["supported", "unsupported_claims"],
};
const VERIFY_SYSTEM = `You are a strict fact checker. Decide whether EVERY claim in the BULLET is supported by the SOURCE.
A claim is unsupported if it adds a technology, number, scope, responsibility, result, or seniority that SOURCE does not state.
Rephrasing is fine. List each unsupported claim briefly.`;

const GAPQ_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          skill: { type: "string" },
          record: { type: "integer", description: "Number of the most likely record, or 0 if none" },
          question: { type: "string", maxLength: 160 },
        },
        required: ["skill", "record", "question"],
      },
    },
  },
  required: ["questions"],
};
const GAPQ_SYSTEM = `The candidate's records do not mention some skills a job asks for. For each missing skill, pick the record
(by number) where they MIGHT have used it, if any, and ask a short yes/no question, e.g. "Did your Telemetry dashboard project use PostgreSQL?".
Never assume they have it. Use record 0 and ask generally if no record is plausible.`;

// ---------- helpers ----------

function recordBlock(r: VaultRecord): string {
  const lines = sourceLines(r).map((l, i) => `[${i + 1}] ${l}`);
  return [
    `Type: ${r.kind}`,
    `Title: ${r.title}${r.org ? ` | ${r.org}` : ""}`,
    `Stack: ${r.stack.join(", ") || "(none listed)"}`,
    "Source lines:",
    ...lines,
  ].join("\n");
}

async function mapLimit<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    }),
  );
  return out;
}

// On-device sessions are single-threaded; keep concurrency low so Nano isn't swamped (cloud is fine either way).
const CONCURRENCY = 2;

export async function tailorResume(jd: string, records: VaultRecord[], onStep: (u: StepUpdate) => void): Promise<TailorOutput> {
  const calls: AiMeta[] = [];
  const track = <T extends AiMeta>(m: T) => (calls.push(m), m);
  const usable = records.filter((r) => sourceLines(r).length || r.kind === "education");
  if (!usable.length) throw new Error("Your Vault is empty. Add at least one experience or project first.");

  // 1. JD skills
  onStep({ id: "extract", status: "running" });
  const jobRes = track(await extractJobSkills(jd));
  const required = dedupeSkills(jobRes.data.required_skills);
  const nice = dedupeSkills(jobRes.data.nice_to_have_skills).filter((s) => !required.includes(s));
  onStep({ id: "extract", status: "done", detail: `${required.length} required, ${nice.length} nice-to-have`, calls: [jobRes] });

  // 2. score each record in its own call
  onStep({ id: "score", status: "running" });
  const scorable = usable.filter((r) => r.kind !== "education");
  const jobBrief = `Job: ${jobRes.data.title}\nRequired skills: ${required.join(", ")}\nNice to have: ${nice.join(", ")}`;
  const scoreCalls: AiMeta[] = [];
  const scores: RecordScore[] = await mapLimit(scorable, CONCURRENCY, async (r) => {
    try {
      const res = track(
        await runAI<{ relevance: number; reason: string }>({
          task: "score_record",
          system: rcPrompt("score_record", SCORE_SYSTEM),
          prompt: `${jobBrief}\n\nRecord:\n${recordBlock(r)}`,
          schema: SCORE_SCHEMA,
        }),
      );
      scoreCalls.push(res);
      return { recordId: r.id, relevance: res.data.relevance, reason: res.data.reason };
    } catch {
      return { recordId: r.id, relevance: 0, reason: "Scoring failed; ranked on skill evidence only" };
    }
  });
  onStep({ id: "score", status: "done", detail: `${scorable.length} records scored separately`, calls: scoreCalls });

  // 3. rank in code
  onStep({ id: "rank", status: "running" });
  const ranked = rankRecords(usable, scores, required, nice);
  const page = selectForOnePage(ranked);
  const chosen = [...page.experiences, ...page.projects].map((x) => x.record);
  onStep({
    id: "rank",
    status: "done",
    detail: `Picked ${page.experiences.length} experience, ${page.projects.length} project (ranked in code by evidence + relevance)`,
  });

  // 4. bullets per record (model sees only that record)
  onStep({ id: "write", status: "running" });
  const writeCalls: AiMeta[] = [];
  const raw = await mapLimit(chosen, CONCURRENCY, async (r) => {
    const max = r.kind === "experience" ? ONE_PAGE.bulletsPerExperience : ONE_PAGE.bulletsPerProject;
    const lines = sourceLines(r);
    const target = [...required, ...nice].filter((s) => ranked.find((x) => x.record.id === r.id)?.matchedRequired.includes(s) || ranked.find((x) => x.record.id === r.id)?.matchedNice.includes(s));
    try {
      const res = track(
        await runAI<{ bullets: { source_line: number; text: string }[] }>({
          task: "write_bullets",
          tier: "quality",
          thinking: "low",
          system: rcPrompt("write_bullets", BULLETS_SYSTEM),
          prompt: `Target role: ${jobRes.data.title}\nEmphasize (only where the record supports it): ${target.join(", ") || "n/a"}\nWrite at most ${max} bullets.\n\n${recordBlock(r)}`,
          schema: BULLETS_SCHEMA,
        }),
      );
      writeCalls.push(res);
      return (res.data.bullets ?? [])
        .filter((b) => b.text?.trim())
        .slice(0, max)
        .map((b) => {
          const source_line = b.source_line >= 1 && b.source_line <= lines.length ? b.source_line - 1 : -1;
          return { text: deslop(b.text.trim(), source_line >= 0 ? lines[source_line] : lines.join(" ")), source_record_id: r.id, source_line };
        });
    } catch {
      // Fall back to the user's own lines verbatim: always honest.
      return lines.slice(0, max).map((l, i) => ({ text: l, source_record_id: r.id, source_line: i }));
    }
  });
  const drafts = raw.flat();
  onStep({ id: "write", status: "done", detail: `${drafts.length} bullets, each tagged with its source record`, calls: writeCalls });

  // 5. verify: deterministic checks + AI fact check against the exact source line
  onStep({ id: "verify", status: "running" });
  const byId = new Map(usable.map((r) => [r.id, r]));
  const verifyCalls: AiMeta[] = [];
  const bullets: CheckedBullet[] = await mapLimit(drafts, CONCURRENCY, async (b) => {
    const r = byId.get(b.source_record_id);
    const issues = verifyBullet(b, r, usable, [...required, ...nice]);
    if (r) {
      const lines = sourceLines(r);
      const source = b.source_line >= 0 ? lines[b.source_line] : lines.join("\n");
      if (b.source_line < 0) issues.push("No valid source line cited");
      try {
        const res = track(
          await runAI<{ supported: boolean; unsupported_claims: string[] }>({
            task: "verify_bullet",
            tier: "quality",
            thinking: "medium",
            system: rcPrompt("verify_bullet", VERIFY_SYSTEM),
            prompt: `SOURCE (stack: ${r.stack.join(", ")}):\n${source}\n\nBULLET:\n${b.text}`,
            schema: VERIFY_SCHEMA,
          }),
        );
        verifyCalls.push(res);
        if (!res.data.supported) issues.push(...(res.data.unsupported_claims ?? []).map((c) => `AI check: ${c}`));
        if (!res.data.supported && !res.data.unsupported_claims?.length) issues.push("AI check: not fully supported by the source");
      } catch {
        /* the deterministic checks still apply */
      }
    }
    if (!issues.length) return { ...b, status: "verified" as const, issues: [] };
    // The reworded bullet added something the source doesn't say: use the user's own line instead,
    // word for word (always true), so the resume has no gap.
    if (r && b.source_line >= 0) {
      const original = sourceLines(r)[b.source_line];
      if (original && !verifyBullet({ ...b, text: original }, r, usable, [...required, ...nice]).length) {
        return { ...b, text: original, status: "verified" as const, issues: [], keptOriginal: true };
      }
    }
    return { ...b, status: "flagged" as const, issues: [...new Set(issues)] };
  });
  const flagged = bullets.filter((b) => b.status === "flagged").length;
  onStep({ id: "verify", status: "done", detail: `${bullets.length - flagged} verified, ${flagged} flagged`, calls: verifyCalls });

  // 6. gap report
  onStep({ id: "gaps", status: "running" });
  const missing = gapSkills(required, usable).concat(gapSkills(nice, usable)).slice(0, 8);
  let gaps: GapQuestion[] = missing.map((skill) => ({ skill, recordId: null, question: `Have you used ${skill} in any project or job?`, answer: null }));
  if (missing.length) {
    const list = scorable.map((r, i) => `[${i + 1}] ${r.title}${r.org ? ` at ${r.org}` : ""} (stack: ${r.stack.join(", ") || "n/a"})`).join("\n");
    try {
      const res = track(
        await runAI<{ questions: { skill: string; record: number; question: string }[] }>({
          task: "gap_questions",
          tier: "quality",
          thinking: "low",
          system: rcPrompt("gap_questions", GAPQ_SYSTEM),
          prompt: `Missing skills: ${missing.join(", ")}\n\nRecords:\n${list}`,
          schema: GAPQ_SCHEMA,
        }),
      );
      gaps = missing.map((skill) => {
        const q = res.data.questions?.find((x) => x.skill.toLowerCase() === skill.toLowerCase());
        const rec = q && q.record >= 1 ? scorable[q.record - 1] : undefined;
        return { skill, recordId: rec?.id ?? null, question: q?.question?.trim() || `Have you used ${skill}?`, answer: null };
      });
      onStep({ id: "gaps", status: "done", detail: `${missing.length} skills not found in your Vault`, calls: [res] });
    } catch {
      onStep({ id: "gaps", status: "done", detail: `${missing.length} skills not found in your Vault` });
    }
  } else {
    onStep({ id: "gaps", status: "done", detail: "Every JD skill is evidenced in your Vault" });
  }

  return {
    job: jobRes.data,
    jobMeta: jobRes,
    selected: { experience: page.experiences.map((x) => x.record), project: page.projects.map((x) => x.record), education: page.education },
    ranked,
    bullets,
    skills: skillsLine(chosen, required, nice),
    gaps,
    calls,
  };
}

/** Re-check a bullet the user edited (deterministic checks only; instant, on-device). */
export function recheckEdited(b: CheckedBullet, records: VaultRecord[], jdSkills: string[]): CheckedBullet {
  const issues = verifyBullet(b, records.find((r) => r.id === b.source_record_id), records, jdSkills);
  return { ...b, status: issues.length ? "flagged" : "edited", issues };
}

// ---------- Vault import from pasted resume text (grounded) ----------

const IMPORT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    records: {
      type: "array",
      maxItems: 12,
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["experience", "project", "education"] },
          title: { type: "string" },
          org: { type: "string" },
          location: { type: "string" },
          start: { type: "string", description: "YYYY-MM or YYYY or empty" },
          end: { type: "string", description: "YYYY-MM, YYYY, present, or empty" },
          stack: { type: "array", items: { type: "string" } },
          responsibilities: { type: "array", items: { type: "string" } },
          outcomes: { type: "array", items: { type: "string" }, description: "Lines with results/metrics, copied from the text" },
        },
        required: ["kind", "title", "org", "location", "start", "end", "stack", "responsibilities", "outcomes"],
      },
    },
  },
  required: ["records"],
};
const IMPORT_SYSTEM = `Split the user's resume text into structured records. COPY wording from the text; do not add, embellish, or infer anything.
Bullets that state a result or number go in outcomes; other bullets in responsibilities. Stack = technologies explicitly named for that entry.`;

export interface ImportedRecord {
  kind: "experience" | "project" | "education";
  title: string;
  org: string;
  location: string;
  start: string;
  end: string;
  stack: string[];
  responsibilities: string[];
  outcomes: string[];
  dropped: number;
}

/**
 * Split resume text into Experience entries. Uses AI when available; if it isn't (offline, quota,
 * billing), reads the text with rules instead (word for word), so importing never just fails.
 */
export async function importFromResumeText(
  text: string,
  isGrounded: (line: string, src: string) => boolean,
): Promise<{ records: ImportedRecord[]; meta: AiMeta | null; aiError?: string }> {
  try {
    return await importWithAI(text, isGrounded);
  } catch (e) {
    const records = parseResumeText(text).map((r) => ({ ...r, dropped: 0 }));
    if (!records.length) throw e;
    return { records, meta: null, aiError: e instanceof Error ? e.message : String(e) };
  }
}

async function importWithAI(text: string, isGrounded: (line: string, src: string) => boolean) {
  const res = await runAI<{ records: Omit<ImportedRecord, "dropped">[] }>({
    task: "import_resume",
    tier: "quality",
    thinking: "low",
    system: rcPrompt("import_resume", IMPORT_SYSTEM),
    prompt: `Resume text:\n"""\n${text.slice(0, 9000)}\n"""`,
    schema: IMPORT_SCHEMA,
  });
  const lower = text.toLowerCase();
  const records: ImportedRecord[] = (res.data.records ?? []).map((r) => {
    const keep = (xs: string[]) => (xs ?? []).filter((l) => isGrounded(l, text));
    const responsibilities = keep(r.responsibilities);
    const outcomes = keep(r.outcomes);
    const stack = (r.stack ?? []).filter((s) => lower.includes(s.toLowerCase()));
    const dropped = (r.responsibilities?.length ?? 0) + (r.outcomes?.length ?? 0) + (r.stack?.length ?? 0) - responsibilities.length - outcomes.length - stack.length;
    return {
      ...r,
      org: lower.includes(r.org.toLowerCase()) ? r.org : "",
      start: lower.includes(r.start.toLowerCase()) ? r.start : "",
      end: r.end.toLowerCase() === "present" || lower.includes(r.end.toLowerCase()) ? r.end : "",
      stack,
      responsibilities,
      outcomes,
      dropped,
    };
  });
  return { records, meta: res as AiMeta };
}
