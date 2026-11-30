/**
 * DESIGN MODE ONLY: firebase/ai stand-in. Returns short, plausible structured answers so AI screens
 * render their finished state. Clearly fake data; never shipped (only aliased in `vite --mode design`).
 */
export type AI = object;
export type ChatSession = { sendMessage: (m: unknown) => Promise<{ response: Resp }> };
export type GenerativeModel = { generateContent: (p: unknown) => Promise<{ response: Resp }>; initializeDeviceModel: (cb: (p: number) => void) => Promise<void> };
export type FunctionCall = { name: string; args: object; id?: string };
export type FunctionDeclarationsTool = object;
export type FunctionResponsePart = object;
type Resp = { text: () => string; inferenceSource: string; functionCalls: () => FunctionCall[] | undefined };

export class GoogleAIBackend {}
export class AgentPlatformBackend {
  constructor(_l?: string) {}
}
export const InferenceMode = { PREFER_ON_DEVICE: "prefer_on_device", ONLY_ON_DEVICE: "only_on_device", ONLY_IN_CLOUD: "only_in_cloud", PREFER_IN_CLOUD: "prefer_in_cloud" };
export const ThinkingLevel = { MINIMAL: "MINIMAL", LOW: "LOW", MEDIUM: "MEDIUM", HIGH: "HIGH" };
const passthrough = (o: object = {}) => o;
export const Schema = new Proxy({}, { get: () => passthrough }) as Record<string, (o?: object) => object>;
export const getAI = (): AI => ({});

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function answerFor(prompt: string): string {
  const p = prompt.toLowerCase();
  if (p.includes("bullet:")) return JSON.stringify({ supported: true, unsupported_claims: [] });
  if (p.includes("write at most")) {
    const lines = [...prompt.matchAll(/^\s*(\d+)\.\s+(.+)$/gm)].map((m) => ({ n: Number(m[1]), t: m[2] }));
    return JSON.stringify({ bullets: lines.slice(0, 3).map((l) => ({ source_line: l.n, text: l.t })) });
  }
  if (p.includes("missing skills:")) return JSON.stringify({ questions: [] });
  if (p.includes("relevance")) return JSON.stringify({ relevance: 7, reason: "Uses the same stack the posting asks for." });
  if (p.includes("job posting") || p.includes("job description")) {
    return JSON.stringify({ title: "Software Engineer", company: "Waymo", required: ["Python", "C++", "Linux"], nice_to_have: ["Kubernetes"], summary: "Backend services for the driver." });
  }
  return JSON.stringify({});
}

export function getGenerativeModel(_ai: AI, _opts: unknown): GenerativeModel & { startChat: () => ChatSession } {
  const respond = async (prompt: unknown): Promise<{ response: Resp }> => {
    await delay(250);
    const text = typeof prompt === "string" ? answerFor(prompt) : "Here is a design-mode answer: 3 applications are waiting on a reply for 14+ days (Figma, Ramp, Notion).";
    return { response: { text: () => text, inferenceSource: "on_device", functionCalls: () => undefined } };
  };
  return {
    generateContent: respond,
    initializeDeviceModel: async (cb) => cb(1),
    startChat: () => ({ sendMessage: respond }),
  };
}
