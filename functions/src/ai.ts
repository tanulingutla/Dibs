/**
 * Server-side AI for the poller (Gemini on Vertex AI, authenticated as the function's service account):
 *  - analyzeWithAI: reads a posting into the same PostingAnalysis shape the rules produce, once per
 *    posting, cached in `postingCache` and shared by every user who follows that company.
 *  - embeddings: posting and Vault-record vectors for meaning-based matching ("recommendation engine"
 *    vs "personalization"), also cached.
 * Everything here is best-effort: if Vertex AI isn't enabled or a call fails, the rules analysis stands.
 * Output is grounded: AI-listed skills must actually appear in the posting text.
 */
import { createHash } from "node:crypto";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { defineString } from "firebase-functions/params";
import { analyzePosting, recordText, textHasSkill, type PostingAnalysis, type VaultRecord } from "../../shared/src/index";

// IDs checked against the current model list (Nov 2026): gemini-3.8-flash is the most capable Flash model;
// gemini-embedding-2 is the current stable embedding model (768 dims recommended).
const AI_MODEL = defineString("AI_MODEL", { default: "gemini-3.8-flash", description: "Gemini model for posting analysis" });
const EMBED_MODEL = defineString("EMBED_MODEL", { default: "gemini-embedding-2", description: "Embedding model for semantic matching" });
const AI_ENABLED = defineString("AI_ENABLED", { default: "true", description: "Set to false to use rules-only posting analysis" });
const AI_LOCATION = defineString("AI_LOCATION", { default: "global", description: "Vertex AI location" });

let client: GoogleGenAI | null = null;
let disabledUntil = 0;
const genai = () => {
  if (!client) client = new GoogleGenAI({ vertexai: true, project: process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT, location: AI_LOCATION.value() });
  return client;
};
const enabled = () => AI_ENABLED.value() !== "false" && Date.now() > disabledUntil;
/** After a configuration error (API disabled, model missing), stop trying for a while instead of failing every job. */
function backOff(e: unknown, what: string) {
  const msg = (e as Error)?.message ?? String(e);
  logger.warn(`${what} unavailable, using rules only for 30 min: ${msg.slice(0, 300)}`);
  disabledUntil = Date.now() + 30 * 60_000;
}

const db = () => getFirestore();
const cacheKey = (feed: string, externalId: string) => createHash("sha256").update(`${feed}|${externalId}`).digest("hex").slice(0, 40);

const SCHEMA = {
  type: "object",
  properties: {
    required: { type: "array", items: { type: "string" }, description: "Technical skills/tools the posting REQUIRES (must-have)" },
    preferred: { type: "array", items: { type: "string" }, description: "Skills listed as preferred, nice to have, bonus or a plus" },
    yearsMin: { type: ["integer", "null"], description: "Minimum years of experience required, null if not stated" },
    degree: { type: ["string", "null"], enum: ["bachelor", "master", "phd", null] },
    sponsorship: { type: ["string", "null"], enum: ["yes", "no", null], description: "Visa sponsorship explicitly offered (yes), explicitly not offered (no), or not stated (null)" },
    workplace: { type: ["string", "null"], enum: ["remote", "hybrid", "onsite", null] },
    level: { type: ["string", "null"], enum: ["intern", "entry", "mid", "senior", "lead", null] },
  },
  required: ["required", "preferred", "yearsMin", "degree", "sponsorship", "workplace", "level"],
};

const SYSTEM = `You read job postings and extract facts. Only report what the posting text states.
- required: concrete technical skills, languages, frameworks, tools or platforms the candidate MUST have. Short names ("Python", "PostgreSQL", "Kubernetes"). Max 15.
- preferred: skills described as preferred, nice to have, bonus, a plus, or ideal. Max 10. Never repeat a required skill.
- Do not list soft skills, degrees, or generic words ("software", "APIs" alone is fine only if stated).
- yearsMin: the smallest number of years of experience required, else null.
- sponsorship: "no" only if it says it will not / cannot sponsor or requires work authorization without sponsorship; "yes" only if it says sponsorship is available.
- level from the title and text: intern, entry (new grad/junior/I), mid (II), senior (senior/staff/principal/III+), lead (manager/director).`;

interface CacheDoc {
  analysis?: PostingAnalysis;
  embedding?: number[];
  at: number;
}

/** AI analysis for a posting, cached per (feed, job). Returns null when AI is off or fails. */
export async function analyzeWithAI(feed: string, job: { externalId: string; title: string; location: string; description: string }): Promise<PostingAnalysis | null> {
  if (!enabled() || job.description.length < 80) return null;
  const ref = db().doc(`postingCache/${cacheKey(feed, job.externalId)}`);
  const cached = (await ref.get()).data() as CacheDoc | undefined;
  if (cached?.analysis) return cached.analysis;
  try {
    const res = await genai().models.generateContent({
      model: AI_MODEL.value(),
      contents: `Title: ${job.title}\nLocation: ${job.location}\n\nPosting:\n${job.description.slice(0, 12_000)}`,
      config: {
        systemInstruction: SYSTEM,
        responseMimeType: "application/json",
        responseJsonSchema: SCHEMA,
        temperature: 0,
        // Extraction needs care (required vs nice-to-have), not long reasoning.
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });
    const raw = JSON.parse(res.text ?? "{}") as Partial<PostingAnalysis>;
    const text = `${job.title}\n${job.description}`;
    // Grounding: keep only skills that actually appear in the posting.
    const grounded = (xs: unknown) => (Array.isArray(xs) ? xs.map(String).filter((s) => s.trim() && textHasSkill(text, s)) : []);
    const rules = analyzePosting(job);
    const required = grounded(raw.required).slice(0, 15);
    const analysis: PostingAnalysis = {
      required,
      preferred: grounded(raw.preferred).filter((p) => !required.some((r) => r.toLowerCase() === p.toLowerCase())).slice(0, 10),
      yearsMin: typeof raw.yearsMin === "number" && raw.yearsMin > 0 && raw.yearsMin <= 20 && text.includes(String(raw.yearsMin)) ? raw.yearsMin : rules.yearsMin,
      degree: raw.degree ?? rules.degree,
      sponsorship: raw.sponsorship ?? rules.sponsorship,
      workplace: raw.workplace ?? rules.workplace,
      salary: rules.salary,
      level: raw.level ?? rules.level,
      source: "ai",
    };
    await ref.set({ analysis, at: Date.now() }, { merge: true });
    return analysis;
  } catch (e) {
    backOff(e, "AI posting analysis");
    return null;
  }
}

async function embed(texts: string[]): Promise<number[][] | null> {
  if (!enabled() || !texts.length) return null;
  try {
    const res = await genai().models.embedContent({
      model: EMBED_MODEL.value(),
      contents: texts.map((t) => t.slice(0, 6000)),
      config: { outputDimensionality: 768 },
    });
    const vecs = (res.embeddings ?? []).map((e) => e.values ?? []);
    return vecs.length === texts.length && vecs.every((v) => v.length) ? vecs : null;
  } catch (e) {
    backOff(e, "Embeddings");
    return null;
  }
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Posting vector, cached alongside its analysis. */
export async function postingEmbedding(feed: string, job: { externalId: string; title: string; description: string }): Promise<number[] | null> {
  const ref = db().doc(`postingCache/${cacheKey(feed, job.externalId)}`);
  const cached = (await ref.get()).data() as CacheDoc | undefined;
  if (cached?.embedding?.length) return cached.embedding;
  const v = await embed([`${job.title}\n${job.description}`]);
  if (!v) return null;
  await ref.set({ embedding: v[0], at: Date.now() }, { merge: true });
  return v[0];
}

/** Vault record vectors for a user, cached per record and refreshed when the record changes. */
export async function recordEmbeddings(uid: string, records: VaultRecord[]): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  if (!records.length || !enabled()) return out;
  const ref = db().doc(`users/${uid}/private/embeddings`);
  const cached = ((await ref.get()).data()?.records ?? {}) as Record<string, { v: number[]; at: number }>;
  const stale = records.filter((r) => !cached[r.id] || cached[r.id].at !== r.updatedAt);
  if (stale.length) {
    const vecs = await embed(stale.map(recordText));
    if (vecs) {
      stale.forEach((r, i) => (cached[r.id] = { v: vecs[i], at: r.updatedAt }));
      // Drop deleted records, then save.
      const live = new Set(records.map((r) => r.id));
      for (const id of Object.keys(cached)) if (!live.has(id)) delete cached[id];
      await ref.set({ records: cached, at: Date.now() });
    }
  }
  for (const r of records) if (cached[r.id]) out.set(r.id, cached[r.id].v);
  return out;
}

/**
 * Structured JSON from Gemini for server features (e.g. answering application questions). Returns null
 * when AI is off or the call fails; callers then fall back to "Needs you".
 */
export async function generateJson<T>(system: string, prompt: string, schema: object): Promise<T | null> {
  if (!enabled()) return null;
  try {
    const res = await genai().models.generateContent({
      model: AI_MODEL.value(),
      contents: prompt,
      config: { systemInstruction: system, responseMimeType: "application/json", responseJsonSchema: schema, temperature: 0.2, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
    });
    return JSON.parse(res.text ?? "null") as T;
  } catch (e) {
    logger.warn(`generateJson failed: ${(e as Error).message.slice(0, 300)}`);
    return null;
  }
}
