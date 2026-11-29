import { getGenerativeModel, Schema, type ChatSession, type FunctionCall, type FunctionDeclarationsTool, type FunctionResponsePart } from "firebase/ai";
import { getDocs, collection, query, where, limit, orderBy } from "firebase/firestore";
import {
  computeMetrics,
  daysSince,
  evidencedSkills,
  formatAgo,
  STATUSES,
  STATUS_LABEL,
  TECH_LEXICON,
  textHasSkill,
  type Application,
  type JobDoc,
  type Status,
} from "@earlybird/shared";
import { ai } from "./hybrid";
import { getFirebase } from "../firebase/app";
import { auth } from "../firebase/auth";
import { rcString, rcPrompt } from "../firebase/remoteConfig";
import { setStatus } from "../data/applications";
import { listVault, listResumes } from "../data/vault";

/**
 * "Ask your job search": Gemini function calling over the user's own data.
 * Runs in the cloud by necessity: Gemini Nano (on-device) does not support tools.
 * The model never sees raw Firestore; it sees only what these tools return.
 * Write actions (updateStatus) require the user to confirm in the UI first.
 */

const uid = () => {
  const u = auth().currentUser;
  if (!u) throw new Error("Not signed in");
  return u.uid;
};

async function loadApps(): Promise<Application[]> {
  const s = await getDocs(collection(getFirebase().db, "users", uid(), "applications"));
  return s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Application, "id">) }));
}
async function loadJobs(): Promise<(JobDoc & { id: string })[]> {
  const s = await getDocs(query(collection(getFirebase().db, "users", uid(), "jobs"), where("dismissed", "==", false), orderBy("firstSeenAt", "desc"), limit(300)));
  return s.docs.map((d) => ({ id: d.id, ...(d.data() as JobDoc) }));
}

const has = (hay: string, needle?: string) => !needle || hay.toLowerCase().includes(needle.toLowerCase().trim());

export const TOOLS: FunctionDeclarationsTool = {
  functionDeclarations: [
    {
      name: "getApplications",
      description: "List the user's tracked job applications with status, company, role and days since applying. Use for questions about progress, who replied, or who hasn't.",
      parameters: Schema.object({
        properties: {
          status: Schema.enumString({ enum: [...STATUSES], description: "Only this status" }),
          company: Schema.string({ description: "Company name filter (substring)" }),
          staleOnly: Schema.boolean({ description: "Only applications with no reply for 14+ days" }),
        },
        optionalProperties: ["status", "company", "staleOnly"],
      }),
    },
    {
      name: "getNewJobs",
      description: "List jobs from the radar (official company job feeds) that match the user's filters. isNew means posted after the company was added.",
      parameters: Schema.object({
        properties: {
          company: Schema.string({ description: "Company name filter (substring)" }),
          sinceHours: Schema.number({ description: "Only jobs first seen in the last N hours" }),
          onlyNew: Schema.boolean({ description: "Only genuinely new postings" }),
        },
        optionalProperties: ["company", "sinceHours", "onlyNew"],
      }),
    },
    {
      name: "getJobFit",
      description:
        "Rank radar jobs by how well the user's Project Vault evidences the technologies each job description mentions. Use for 'which roles fit me'. Fit is computed from evidence, not guessed.",
      parameters: Schema.object({
        properties: {
          company: Schema.string({ description: "Company name filter (substring)" }),
          limit: Schema.number({ description: "Max results, default 5" }),
        },
        optionalProperties: ["company", "limit"],
      }),
    },
    {
      name: "getGaps",
      description: "Skills that job descriptions asked for but the user's Vault does not evidence, from the user's tailored resumes' gap reports.",
      parameters: Schema.object({
        properties: { company: Schema.string({ description: "Company name filter" }) },
        optionalProperties: ["company"],
      }),
    },
    {
      name: "getStats",
      description: "Search statistics: funnel, response rate, median time to response, speed from posting to applying.",
    },
    {
      name: "updateStatus",
      description: "Change an application's status. The user must confirm in the UI; if they decline, the result says so.",
      parameters: Schema.object({
        properties: {
          applicationId: Schema.string({ description: "id from getApplications" }),
          status: Schema.enumString({ enum: [...STATUSES] }),
        },
      }),
    },
  ],
};

export interface ConfirmRequest {
  title: string;
  detail: string;
}

type Args = Record<string, unknown>;

export async function runTool(call: FunctionCall, confirm: (r: ConfirmRequest) => Promise<boolean>): Promise<object> {
  const a = (call.args ?? {}) as Args;
  const now = Date.now();
  switch (call.name) {
    case "getApplications": {
      const apps = await loadApps();
      const m = computeMetrics(apps, now);
      const stale = new Set(m.stale.map((x) => x.id));
      const rows = apps
        .filter((x) => (!a.status || x.status === a.status) && has(x.company, a.company as string) && (!a.staleOnly || stale.has(x.id)))
        .slice(0, 60)
        .map((x) => ({
          id: x.id,
          company: x.company,
          title: x.title,
          status: STATUS_LABEL[x.status],
          daysSinceApplied: daysSince(x.appliedAt, now),
          replied: x.firstResponseAt !== null,
          noReply14d: stale.has(x.id),
        }));
      return { count: rows.length, applications: rows };
    }
    case "getNewJobs": {
      const since = typeof a.sinceHours === "number" ? now - a.sinceHours * 3_600_000 : 0;
      const jobs = (await loadJobs())
        .filter((j) => has(j.company, a.company as string) && j.firstSeenAt >= since && (!a.onlyNew || j.isNew))
        .slice(0, 30)
        .map((j) => ({ jobId: j.id, title: j.title, company: j.company, location: j.location, posted: formatAgo(j.postedAt, now, j.postedAtPrecision), isNew: j.isNew, applyUrl: j.applyUrl }));
      return { count: jobs.length, jobs };
    }
    case "getJobFit": {
      const [jobs, vault] = await Promise.all([loadJobs(), listVault()]);
      const n = Math.min(10, Math.max(1, Number(a.limit) || 5));
      const ranked = jobs
        .filter((j) => has(j.company, a.company as string) && j.description.length > 100)
        .map((j) => {
          const mentioned = TECH_LEXICON.filter((s) => s.length > 1 && textHasSkill(`${j.title}\n${j.description}`, s));
          const matched = mentioned.filter((s) => vault.some((r) => evidencedSkills(r, [s]).length));
          const missing = mentioned.filter((s) => !matched.includes(s));
          return {
            jobId: j.id,
            title: j.title,
            company: j.company,
            location: j.location,
            fitPercent: mentioned.length ? Math.round((matched.length / mentioned.length) * 100) : null,
            matchedSkills: matched.slice(0, 10),
            missingSkills: missing.slice(0, 6),
            applyUrl: j.applyUrl,
          };
        })
        .filter((x) => x.fitPercent !== null)
        .sort((x, y) => (y.fitPercent ?? 0) - (x.fitPercent ?? 0))
        .slice(0, n);
      return { method: "technologies in the job description that your Vault records evidence", vaultRecords: vault.length, jobs: ranked };
    }
    case "getGaps": {
      const resumes = (await listResumes()).filter((r) => has(r.company, a.company as string)).slice(0, 10);
      const counts = new Map<string, number>();
      resumes.forEach((r) => r.gaps.filter((g) => g.answer !== "yes").forEach((g) => counts.set(g.skill, (counts.get(g.skill) ?? 0) + 1)));
      return {
        resumesConsidered: resumes.length,
        topGaps: [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12).map(([skill, jobs]) => ({ skill, askedByJobs: jobs })),
        perJob: resumes.map((r) => ({ job: `${r.jobTitle} at ${r.company}`, missing: r.gaps.filter((g) => g.answer !== "yes").map((g) => g.skill) })),
      };
    }
    case "getStats": {
      const m = computeMetrics(await loadApps(), now);
      return {
        tracked: m.total,
        applied: m.applied,
        responseRatePercent: m.responseRate === null ? null : Math.round(m.responseRate * 100),
        medianDaysToFirstReply: m.medianDaysToResponse,
        funnel: m.funnel.map((f) => ({ stage: STATUS_LABEL[f.stage], count: f.count })),
        rejected: m.rejected,
        medianMinutesFromPostingToApply: m.speed.medianMinutes,
        appliedWithin60MinOfPosting: m.speed.within60,
        staleCount: m.stale.length,
      };
    }
    case "updateStatus": {
      const id = String(a.applicationId ?? "");
      const status = a.status as Status;
      if (!STATUSES.includes(status)) return { ok: false, error: "invalid status" };
      const app = (await loadApps()).find((x) => x.id === id);
      if (!app) return { ok: false, error: "application not found; call getApplications for ids" };
      const ok = await confirm({ title: `Move to ${STATUS_LABEL[status]}?`, detail: `${app.title} at ${app.company} (currently ${STATUS_LABEL[app.status]})` });
      if (!ok) return { ok: false, error: "The user declined this change." };
      await setStatus(id, status, "user");
      return { ok: true, application: `${app.title} at ${app.company}`, newStatus: STATUS_LABEL[status] };
    }
    default:
      return { error: `Unknown tool ${call.name}` };
  }
}

const SYSTEM = `You are Earlybird, an assistant for the user's own job search. Answer using ONLY data returned by your tools; call them instead of guessing.
Be concise and concrete: name companies and roles, give counts. When listing jobs include the apply link.
Plain language: short sentences, no filler ("Great question", "I'd be happy to"), no hype words, no emoji. Use a short list when listing several items.
Never invent jobs, applications, skills or statistics. If a tool returns nothing, say so and suggest the next step in the app.
To change a status, call updateStatus (the user confirms in the UI).`;

export function startChat(): ChatSession {
  const model = getGenerativeModel(ai(), {
    model: rcString("chat_model"),
    systemInstruction: rcPrompt("chat_system", SYSTEM),
    tools: [TOOLS],
  });
  return model.startChat();
}

export interface TurnResult {
  text: string;
  toolCalls: { name: string; args: object }[];
  latencyMs: number;
  model: string;
}

/** One user turn: send, execute any requested tools, loop until the model answers in text. */
export async function ask(chat: ChatSession, message: string, confirm: (r: ConfirmRequest) => Promise<boolean>): Promise<TurnResult> {
  const t0 = performance.now();
  const toolCalls: TurnResult["toolCalls"] = [];
  let result = await chat.sendMessage(message);
  for (let round = 0; round < 6; round++) {
    const calls = result.response.functionCalls() ?? [];
    if (!calls.length) break;
    const parts: FunctionResponsePart[] = [];
    for (const call of calls) {
      toolCalls.push({ name: call.name, args: call.args ?? {} });
      let response: object;
      try {
        response = await runTool(call, confirm);
      } catch (e) {
        response = { error: (e as Error).message };
      }
      parts.push({ type: "functionResponse", functionResponse: { name: call.name, response, ...(call.id ? { id: call.id } : {}) } });
    }
    result = await chat.sendMessage(parts);
  }
  return { text: result.response.text(), toolCalls, latencyMs: Math.round(performance.now() - t0), model: rcString("chat_model") };
}
