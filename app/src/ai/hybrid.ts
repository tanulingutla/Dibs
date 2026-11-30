import {
  getAI,
  getGenerativeModel,
  AgentPlatformBackend,
  GoogleAIBackend,
  InferenceMode,
  type AI,
  type GenerativeModel,
  ThinkingLevel,
} from "firebase/ai";
import { getFirebase } from "../firebase/app";
import { rcString } from "../firebase/remoteConfig";
import { getPrivateMode } from "./privacy";

/**
 * Hybrid inference via Firebase AI Logic.
 *   default      -> InferenceMode.PREFER_ON_DEVICE (Gemini Nano in Chrome, cloud Gemini fallback)
 *   private mode -> InferenceMode.ONLY_ON_DEVICE   (never leaves the device; fails if Nano unavailable)
 * Every call reports where it ran (response.inferenceSource) and its latency so the UI can show a badge.
 */

export type AiSource = "on_device" | "in_cloud" | "unknown";

export interface AiMeta {
  source: AiSource;
  latencyMs: number;
  /** Cloud model name when the call ran in the cloud; "Gemini Nano" on device. */
  model: string;
  task: string;
}

export interface AiResult<T> extends AiMeta {
  data: T;
  text: string;
}

/** A JSON Schema object (subset understood by both Gemini and Chrome's Prompt API). */
export type JsonSchema = Record<string, unknown>;

export interface AiRequest {
  /** Short task name, shown in the UI and used for Remote Config prompt overrides. */
  task: string;
  system?: string;
  prompt: string;
  /** If set, output is constrained to this JSON Schema on both device and cloud. */
  schema?: JsonSchema;
  /** Force on-device only for this call (e.g. email bodies), regardless of the global setting. */
  onDeviceOnly?: boolean;
  /** Cloud model tier: "fast" for high-volume extraction, "quality" where wording/judgment matter. */
  tier?: "fast" | "quality";
  /** Cloud thinking level for the quality tier (more thinking = better checks, slower). */
  thinking?: "low" | "medium" | "high";
}

const THINKING = { low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH } as const;
const cloudModelFor = (req: AiRequest) => rcString(req.tier === "quality" ? "cloud_model_quality" : "cloud_model");

export class OnDeviceUnavailableError extends Error {
  constructor(cause?: unknown) {
    super(
      "On-device AI (Gemini Nano) is not available in this browser, and Private mode / this task forbids cloud fallback. " +
        "Enable chrome://flags/#prompt-api-for-gemini-nano and relaunch Chrome, then download the model in Settings.",
    );
    this.name = "OnDeviceUnavailableError";
    if (cause) this.cause = cause;
  }
}

let aiInstance: AI | undefined;
export function ai(): AI {
  // Limited-use App Check tokens enable replay protection for AI Logic requests.
  // Provider is set in Remote Config: "agent_platform" (Vertex AI, billed to the Blaze account) or
  // "google" (Gemini Developer API). Switching needs no app update.
  const backend = rcString("ai_backend") === "google" ? new GoogleAIBackend() : new AgentPlatformBackend(rcString("ai_location") || "global");
  aiInstance ??= getAI(getFirebase().app, { backend, useLimitedUseAppCheckTokens: true });
  return aiInstance;
}

const modelCache = new Map<string, GenerativeModel>();

function modelFor(req: AiRequest, onDeviceOnly: boolean): GenerativeModel {
  const cloudModel = cloudModelFor(req);
  const key = JSON.stringify([onDeviceOnly, cloudModel, req.thinking ?? "", req.system ?? "", req.schema ?? null]);
  let model = modelCache.get(key);
  if (model) return model;

  model = getGenerativeModel(ai(), {
    mode: onDeviceOnly ? InferenceMode.ONLY_ON_DEVICE : InferenceMode.PREFER_ON_DEVICE,
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: "text", languages: ["en"] }],
        expectedOutputs: [{ type: "text", languages: ["en"] }],
        ...(req.system ? { initialPrompts: [{ role: "system", content: [{ type: "text", value: req.system }] }] } : {}),
      },
      ...(req.schema ? { promptOptions: { responseConstraint: req.schema } } : {}),
    },
    inCloudParams: {
      model: cloudModel,
      ...(req.system ? { systemInstruction: req.system } : {}),
      generationConfig: {
        temperature: 0.2,
        ...(req.thinking ? { thinkingConfig: { thinkingLevel: THINKING[req.thinking] } } : {}),
        ...(req.schema ? { responseMimeType: "application/json", responseJsonSchema: req.schema } : {}),
      },
    },
  });
  modelCache.set(key, model);
  return model;
}

/** Parses model JSON output, tolerating code fences some models add. */
export function parseJsonLoose<T>(text: string): T {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const start = trimmed.search(/[[{]/);
    const end = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1)) as T;
    throw new Error(`AI returned invalid JSON: ${trimmed.slice(0, 120)}`);
  }
}

export async function runAI<T = string>(req: AiRequest): Promise<AiResult<T>> {
  const onDeviceOnly = req.onDeviceOnly || getPrivateMode();
  const model = modelFor(req, onDeviceOnly);
  const t0 = performance.now();
  let response;
  try {
    response = (await model.generateContent(req.prompt)).response;
  } catch (err) {
    if (onDeviceOnly) throw new OnDeviceUnavailableError(err);
    throw err;
  }
  const latencyMs = Math.round(performance.now() - t0);
  const text = response.text();
  const source: AiSource = (response.inferenceSource as AiSource | undefined) ?? "unknown";
  const data = (req.schema ? parseJsonLoose<T>(text) : text) as T;
  return {
    data,
    text,
    source,
    latencyMs,
    model: source === "on_device" ? "Gemini Nano" : cloudModelFor(req),
    task: req.task,
  };
}

// ---------- On-device model status (Chrome Prompt API) ----------

export type DeviceAvailability = "available" | "downloadable" | "downloading" | "unavailable" | "unsupported";

interface PromptApiGlobal {
  availability(opts?: unknown): Promise<string>;
}

export async function onDeviceAvailability(): Promise<DeviceAvailability> {
  const LM = (globalThis as unknown as { LanguageModel?: PromptApiGlobal }).LanguageModel;
  if (!LM) return "unsupported";
  try {
    const a = await LM.availability({
      expectedInputs: [{ type: "text", languages: ["en"] }],
      expectedOutputs: [{ type: "text", languages: ["en"] }],
    });
    return (["available", "downloadable", "downloading", "unavailable"].includes(a) ? a : "unavailable") as DeviceAvailability;
  } catch {
    return "unavailable";
  }
}

/** Must be called from a user gesture (button click). Downloads Gemini Nano if needed. */
export async function downloadOnDeviceModel(onProgress: (pct: number) => void): Promise<void> {
  const model = modelFor({ task: "warmup", prompt: "" }, true);
  await model.initializeDeviceModel((v) => onProgress(Math.round(v * 1000) / 10));
}
