import { rcPrompt } from "../firebase/remoteConfig";
import { runAI, type AiResult, type JsonSchema } from "./hybrid";

export interface JobSkills {
  title: string;
  company: string;
  seniority: "intern" | "junior" | "mid" | "senior" | "staff+" | "unknown";
  required_skills: string[];
  nice_to_have_skills: string[];
}

const JOB_SKILLS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    company: { type: "string" },
    seniority: { type: "string", enum: ["intern", "junior", "mid", "senior", "staff+", "unknown"] },
    required_skills: { type: "array", items: { type: "string" }, maxItems: 25 },
    nice_to_have_skills: { type: "array", items: { type: "string" }, maxItems: 20 },
  },
  required: ["title", "company", "seniority", "required_skills", "nice_to_have_skills"],
};

const JOB_SKILLS_SYSTEM = `You extract facts from a job description. Use only what the text states.
Skills are concrete technologies, tools, languages, frameworks, or domain skills (e.g. "TypeScript", "Kubernetes", "A/B testing").
Return each skill as a short canonical name. If the company or title is not stated, use "".`;

/** Max characters of JD we send; Gemini Nano's context is ~9k tokens. */
const MAX_JD_CHARS = 12_000;

export function extractJobSkills(jobDescription: string): Promise<AiResult<JobSkills>> {
  return runAI<JobSkills>({
    task: "extract_job_skills",
    system: rcPrompt("extract_job_skills", JOB_SKILLS_SYSTEM),
    prompt: `Job description:\n"""\n${jobDescription.slice(0, MAX_JD_CHARS)}\n"""`,
    schema: JOB_SKILLS_SCHEMA,
  });
}
