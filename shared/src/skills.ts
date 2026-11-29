/**
 * Skill detection in job postings and a small "related skills" graph for partial credit
 * (knowing MySQL is real evidence you can pick up PostgreSQL, but it isn't the same skill).
 */
import { containsTerm } from "./ats/match";
import { canonicalSkill, dedupeSkills, evidencedSkills, skillForms, TECH_LEXICON, type VaultRecord } from "./honesty";

/** Lexicon terms that are too ambiguous in plain English to count as a requirement on their own. */
const AMBIGUOUS = new Set(["c", "r", "go", "express", "unity", "rails", "swift", "excel", "spring", "spark", "git", "ios"]);
/**
 * Engineering concepts postings ask for as often as tools ("distributed systems", "APIs"). They are
 * matched against Vault text the same way, but kept out of TECH_LEXICON so the bullet checker
 * doesn't treat them as technologies that must be evidenced.
 */
export const CONCEPT_LEXICON = [
  "distributed systems", "system design", "apis", "microservices", "data structures", "algorithms",
  "machine learning", "deep learning", "computer vision", "natural language processing", "data pipelines",
  "frontend", "backend", "full stack", "ci/cd", "unit testing", "observability", "performance optimization",
  "mobile development", "cloud infrastructure", "data modeling", "statistics", "a/b testing", "mcp",
];
const JD_LEXICON = [...TECH_LEXICON.filter((t) => !AMBIGUOUS.has(t)), ...CONCEPT_LEXICON];
/** Alias spellings that are ordinary words in a job posting ("Go to market", "the rest of", "next steps"). */
const AMBIGUOUS_FORMS = new Set([...AMBIGUOUS, "next", "rest", "node", "ts", "tf", "ci", "ai", "ml"]);
const mentions = (text: string, skill: string) => skillForms(skill).some((f) => f && !AMBIGUOUS_FORMS.has(f) && containsTerm(text, f));

/** Technologies a posting asks for, most-mentioned first (max 15). The user's own skills are searched for too. */
export function jobSkills(title: string, description: string, extra: string[] = []): string[] {
  const text = `${title}\n${description}`;
  const lower = text.toLowerCase();
  // The user's own spelling wins ("Figma"), then the posting's ("PostgreSQL"), then the lexicon's.
  const display = (s: string) => {
    const i = lower.indexOf(s.toLowerCase());
    return i >= 0 && !/^[a-z]/.test(s) ? s : i >= 0 ? text.slice(i, i + s.length) : s;
  };
  const found = [...extra.map((s) => s.trim()), ...JD_LEXICON]
    .filter((s) => s && mentions(text, s))
    .map((s, order) => ({ s: display(s), n: countForms(lower, s), order }))
    .sort((a, b) => b.n - a.n || a.order - b.order)
    .map((x) => x.s);
  return dedupeSkills(found).slice(0, 15);
}

function countForms(lower: string, skill: string): number {
  const k = skill.toLowerCase();
  let n = 0;
  for (let i = lower.indexOf(k); i !== -1; i = lower.indexOf(k, i + k.length)) n++;
  return Math.max(1, n);
}

/** Groups of interchangeable-ish skills. Experience with one earns half credit for another. */
export const RELATED_GROUPS: string[][] = [
  ["postgresql", "mysql", "sqlite", "sql server", "oracle", "mariadb", "sql"],
  ["mongodb", "dynamodb", "cassandra", "firebase", "couchbase"],
  ["react", "vue", "angular", "svelte", "next.js"],
  ["amazon web services", "google cloud", "microsoft azure"],
  ["pytorch", "tensorflow", "keras", "jax"],
  ["django", "flask", "fastapi"],
  ["node.js", "express", "nestjs"],
  ["kafka", "rabbitmq", "pub/sub", "kinesis"],
  ["docker", "kubernetes"],
  ["typescript", "javascript"],
  ["jest", "cypress", "playwright", "selenium"],
  ["terraform", "ansible", "pulumi", "cloudformation"],
  ["tableau", "power bi", "looker"],
  ["spark", "hadoop"],
  ["airflow", "dagster", "prefect", "dbt"],
  ["java", "kotlin", "scala"],
  ["c++", "c", "rust"],
  ["github actions", "jenkins", "circleci", "gitlab ci"],
  ["snowflake", "bigquery", "redshift", "databricks"],
  ["scikit-learn", "pandas", "numpy"],
  ["android", "flutter", "react native", "kotlin"],
  ["large language models", "langchain", "openai", "gemini", "hugging face"],
];

export function relatedSkills(skill: string): string[] {
  const c = canonicalSkill(skill);
  return [...new Set(RELATED_GROUPS.filter((g) => g.includes(c)).flat())].filter((s) => s !== c);
}

export interface Evidence {
  skill: string;
  /** "direct": a record shows this exact skill; "related": a record shows a related one. */
  kind: "direct" | "related" | "none";
  /** For related evidence: the skill the user actually has. */
  via?: string;
  /** Titles of the records that prove it. */
  proof: string[];
}

export function evidenceFor(skill: string, records: VaultRecord[]): Evidence {
  const direct = records.filter((r) => evidencedSkills(r, [skill]).length);
  if (direct.length) return { skill, kind: "direct", proof: direct.map((r) => r.title).slice(0, 2) };
  for (const rel of relatedSkills(skill)) {
    const via = records.filter((r) => evidencedSkills(r, [rel]).length);
    if (via.length) return { skill, kind: "related", via: displayFor(rel, via[0]), proof: via.map((r) => r.title).slice(0, 2) };
  }
  return { skill, kind: "none", proof: [] };
}

/** Use the user's own spelling of a related skill when their record lists it. */
function displayFor(canon: string, r: VaultRecord): string {
  return r.stack.find((s) => canonicalSkill(s) === canon) ?? canon;
}
