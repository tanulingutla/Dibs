/**
 * Honest resume tailoring: deterministic guarantees that do not depend on the model behaving.
 *  - Skills are "evidenced" only if they appear in the user's own Vault record text.
 *  - Every bullet carries source_record_id (+ the source line it was written from).
 *  - verifyBullet flags numbers, dates, employers and technologies that are not in the source record.
 */
import { containsTerm } from "./ats/match";

export type RecordKind = "experience" | "project" | "education";

/** users/{uid}/vault/{id}: one structured, user-authored record. */
export interface VaultRecord {
  id: string;
  kind: RecordKind;
  /** Role (experience), project name (project), or degree (education). */
  title: string;
  /** Employer (experience), school (education), "" or org for projects. */
  org: string;
  location: string;
  /** "YYYY-MM" or "YYYY"; end may be "present". */
  start: string;
  end: string;
  stack: string[];
  responsibilities: string[];
  outcomes: string[];
  links: string[];
  summary: string;
  updatedAt: number;
}

export type NewVaultRecord = Omit<VaultRecord, "id" | "updatedAt">;

/** The numbered evidence lines a bullet may be written from. */
export function sourceLines(r: VaultRecord): string[] {
  return [...r.responsibilities, ...r.outcomes, ...(r.summary ? [r.summary] : [])].map((s) => s.trim()).filter(Boolean);
}

export function recordText(r: VaultRecord): string {
  return [r.title, r.org, r.location, r.start, r.end, r.stack.join(", "), ...sourceLines(r), r.links.join(" ")].join("\n");
}

// ---------- skill normalization ----------

const ALIASES: [string, string[]][] = [
  ["postgresql", ["postgres", "psql", "postgre sql"]],
  ["javascript", ["js", "ecmascript"]],
  ["typescript", ["ts"]],
  ["kubernetes", ["k8s"]],
  ["node.js", ["node", "nodejs", "node js"]],
  ["react", ["react.js", "reactjs", "react js"]],
  ["next.js", ["nextjs", "next"]],
  ["vue", ["vue.js", "vuejs"]],
  ["google cloud", ["gcp", "google cloud platform"]],
  ["amazon web services", ["aws"]],
  ["microsoft azure", ["azure"]],
  ["machine learning", ["ml"]],
  ["artificial intelligence", ["ai"]],
  ["large language models", ["llm", "llms"]],
  ["continuous integration", ["ci", "ci/cd", "ci cd"]],
  ["golang", ["go"]],
  ["c#", ["csharp", "c sharp"]],
  ["c++", ["cpp"]],
  ["mongodb", ["mongo"]],
  ["tensorflow", ["tf"]],
  ["rest api", ["rest", "restful", "rest apis", "restful apis"]],
  ["apis", ["api", "api design", "apis and"]],
  ["distributed systems", ["distributed system", "distributed computing"]],
  ["system design", ["systems design", "software architecture"]],
  ["data structures", ["data structures and algorithms", "dsa"]],
  ["data pipelines", ["data pipeline", "etl", "elt", "etl pipelines"]],
  ["natural language processing", ["nlp"]],
  ["computer vision", ["cv models"]],
  ["full stack", ["full-stack", "fullstack"]],
  ["frontend", ["front-end", "front end"]],
  ["backend", ["back-end", "back end"]],
  ["ci/cd", ["cicd", "continuous delivery", "continuous deployment"]],
  ["observability", ["monitoring and alerting", "telemetry"]],
  ["grpc", ["g rpc"]],
  ["sql", ["structured query language"]],
  ["firebase", ["firestore"]],
];

const CANON = new Map<string, string>();
for (const [canon, alts] of ALIASES) {
  CANON.set(canon, canon);
  for (const a of alts) CANON.set(a, canon);
}

export function canonicalSkill(s: string): string {
  const k = s.toLowerCase().trim();
  return CANON.get(k) ?? k;
}

/** All surface forms that count as evidence for a skill. */
export function skillForms(s: string): string[] {
  const c = canonicalSkill(s);
  const forms = new Set([s.toLowerCase().trim(), c]);
  for (const [canon, alts] of ALIASES) if (canon === c) alts.forEach((a) => forms.add(a));
  return [...forms];
}

export function textHasSkill(text: string, skill: string): boolean {
  return skillForms(skill).some((f) => f.length > 0 && containsTerm(text, f));
}

/** Skills from `skills` that the record actually evidences (stack or its own text). */
export function evidencedSkills(r: VaultRecord, skills: string[]): string[] {
  const text = recordText(r);
  const stack = r.stack.map(canonicalSkill);
  return skills.filter((s) => stack.includes(canonicalSkill(s)) || textHasSkill(text, s));
}

/** JD skills that no Vault record evidences. */
export function gapSkills(jdSkills: string[], records: VaultRecord[]): string[] {
  const uniq = dedupeSkills(jdSkills);
  return uniq.filter((s) => !records.some((r) => evidencedSkills(r, [s]).length > 0));
}

export function dedupeSkills(skills: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of skills) {
    const c = canonicalSkill(s);
    if (!c || seen.has(c)) continue;
    seen.add(c);
    out.push(s.trim());
  }
  return out;
}

// ---------- ranking (in code, not by the model) ----------

export interface RecordScore {
  recordId: string;
  /** Model's 0-10 relevance judgement from its own call. */
  relevance: number;
  reason: string;
}

export interface RankedRecord {
  record: VaultRecord;
  relevance: number;
  matchedRequired: string[];
  matchedNice: string[];
  score: number;
  reason: string;
}

export function rankRecords(records: VaultRecord[], scores: RecordScore[], required: string[], nice: string[]): RankedRecord[] {
  const byId = new Map(scores.map((s) => [s.recordId, s]));
  const reqTotal = Math.max(1, required.length);
  return records
    .map((record) => {
      const s = byId.get(record.id);
      const relevance = Math.max(0, Math.min(10, Number(s?.relevance) || 0));
      const matchedRequired = evidencedSkills(record, required);
      const matchedNice = evidencedSkills(record, nice);
      const coverage = (2 * matchedRequired.length + matchedNice.length) / (2 * reqTotal + Math.max(1, nice.length));
      // Evidence-weighted: the model's opinion can't outrank actual skill overlap on its own.
      const score = Math.round((0.55 * (relevance / 10) + 0.45 * Math.min(1, coverage * 1.5)) * 1000) / 1000;
      return { record, relevance, matchedRequired, matchedNice, score, reason: s?.reason ?? "" };
    })
    .sort((a, b) => b.score - a.score);
}

export const ONE_PAGE = { experiences: 4, projects: 4, bulletsPerExperience: 6, bulletsPerProject: 4, skills: 24 };

/** Pick what fits on one page; education always included. Experiences shown newest first. */
export function selectForOnePage(ranked: RankedRecord[]) {
  const pick = (kind: RecordKind, n: number) => ranked.filter((r) => r.record.kind === kind && r.score > 0.05).slice(0, n);
  const byDate = (a: RankedRecord, b: RankedRecord) => dateKey(b.record) - dateKey(a.record);
  return {
    experiences: pick("experience", ONE_PAGE.experiences).sort(byDate),
    projects: pick("project", ONE_PAGE.projects),
    education: ranked.filter((r) => r.record.kind === "education").map((r) => r.record),
  };
}

function dateKey(r: VaultRecord): number {
  const end = r.end.toLowerCase() === "present" || !r.end ? "9999-12" : r.end;
  const [y, m] = end.split("-").map(Number);
  return (y || 0) * 12 + (m || 0);
}

// ---------- bullets + verification ----------

export interface Bullet {
  text: string;
  source_record_id: string;
  /** Index into sourceLines(record) the bullet was written from (-1 if unknown). */
  source_line: number;
}

export type BulletStatus = "verified" | "flagged" | "edited";

export interface CheckedBullet extends Bullet {
  status: BulletStatus;
  issues: string[];
  /** The AI's rewording didn't check out, so the user's original line is used word for word. */
  keptOriginal?: boolean;
}

/** Common technologies; any of these appearing in a bullet must be evidenced by its source record. */
export const TECH_LEXICON = [
  "python", "java", "javascript", "typescript", "go", "golang", "rust", "c", "c++", "c#", "ruby", "php", "swift", "kotlin", "scala", "r", "matlab", "sql",
  "react", "angular", "vue", "svelte", "next.js", "node.js", "express", "django", "flask", "fastapi", "spring", "rails", ".net", "graphql", "grpc", "rest api",
  "postgresql", "mysql", "sqlite", "mongodb", "redis", "cassandra", "dynamodb", "elasticsearch", "kafka", "rabbitmq", "spark", "hadoop", "airflow", "dbt", "snowflake", "bigquery",
  "docker", "kubernetes", "terraform", "ansible", "jenkins", "github actions", "amazon web services", "google cloud", "microsoft azure", "firebase", "linux", "nginx",
  "pytorch", "tensorflow", "scikit-learn", "pandas", "numpy", "keras", "opencv", "large language models", "gemini", "openai", "langchain", "hugging face",
  "html", "css", "tailwind", "webpack", "vite", "jest", "cypress", "playwright", "selenium", "figma", "android", "ios", "flutter", "react native", "unity",
  "tableau", "power bi", "excel", "salesforce", "jira", "git", "ros", "cuda", "webassembly", "websockets", "oauth", "microservices", "serverless",
];

const NUM_RE = /\$?\d[\d,]*(?:\.\d+)?(?:%|\+|(?:ms|s|x|k|m|b)\b)?/gi;
const YEAR_RE = /\b(?:19|20)\d{2}\b/g;

function normNum(s: string): string {
  return s.toLowerCase().replace(/[\s,$]/g, "").replace(/\+$/, "");
}

/**
 * Deterministic claim check. Flags:
 *  - numbers/metrics not present in the source record,
 *  - years not in the record,
 *  - technologies (lexicon + JD skills) not evidenced by the record,
 *  - employers/orgs from OTHER records,
 *  - unknown source_record_id.
 */
export function verifyBullet(b: Bullet, record: VaultRecord | undefined, others: VaultRecord[], extraSkills: string[] = []): string[] {
  if (!record || record.id !== b.source_record_id) return ["Unknown source record"];
  const issues: string[] = [];
  const src = recordText(record);
  const srcNums = new Set((src.match(NUM_RE) ?? []).map(normNum));

  for (const n of b.text.match(NUM_RE) ?? []) {
    const k = normNum(n);
    if (!k || /^[01]$/.test(k)) continue; // "1 of", "0 to" are not metrics
    if (!srcNums.has(k)) issues.push(`Number "${n.trim()}" is not in the source`);
  }
  for (const y of b.text.match(YEAR_RE) ?? []) if (!src.includes(y)) issues.push(`Date "${y}" is not in the source`);

  // JD skills first so issues use the posting's own casing.
  const skills = dedupeSkills([...extraSkills, ...TECH_LEXICON]);
  for (const s of skills) {
    // Single letters ("c", "r") are too ambiguous in prose to flag.
    if (canonicalSkill(s).length <= 1) continue;
    if (textHasSkill(b.text, s) && evidencedSkills(record, [s]).length === 0) issues.push(`"${s}" is not in this record`);
  }

  for (const o of others) {
    if (o.id === record.id || !o.org || o.org.length < 3) continue;
    if (containsTerm(b.text, o.org) && !containsTerm(src, o.org)) issues.push(`Mentions "${o.org}" from a different record`);
  }
  return [...new Set(issues)];
}

/** Grounding check for AI-structured imports: keep lines mostly made of words from the user's text. */
export function isGrounded(line: string, sourceText: string, threshold = 0.7): boolean {
  const words = (s: string) => s.toLowerCase().match(/[a-z0-9+#.]{3,}/g) ?? [];
  const src = new Set(words(sourceText));
  const w = words(line);
  if (!w.length) return false;
  return w.filter((x) => src.has(x)).length / w.length >= threshold;
}

/** Skills line: only evidenced skills, JD-required first, then nice-to-have, then the rest of the stack. */
export function skillsLine(selected: VaultRecord[], required: string[], nice: string[], max = ONE_PAGE.skills): string[] {
  const evidenced = (list: string[]) => list.filter((s) => selected.some((r) => evidencedSkills(r, [s]).length));
  const stack = selected.flatMap((r) => r.stack);
  return dedupeSkills([...evidenced(required), ...evidenced(nice), ...stack]).slice(0, max);
}
