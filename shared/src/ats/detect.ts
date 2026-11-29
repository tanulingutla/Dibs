import type { AtsRef } from "./types";

/**
 * Detect a company's applicant tracking system from a careers URL, or from the careers page HTML
 * (many company sites embed a Greenhouse/Lever/Ashby/Workday board).
 */

const TOKEN = "([A-Za-z0-9][\\w.-]*)";

const URL_RULES: { re: RegExp; build: (m: RegExpMatchArray) => AtsRef }[] = [
  { re: new RegExp(`boards-api\\.greenhouse\\.io/v1/boards/${TOKEN}`, "i"), build: (m) => ({ kind: "greenhouse", token: m[1] }) },
  { re: new RegExp(`(?:boards|job-boards)(?:\\.eu)?\\.greenhouse\\.io/embed/job_board(?:/js)?\\?for=${TOKEN}`, "i"), build: (m) => ({ kind: "greenhouse", token: m[1] }) },
  { re: new RegExp(`(?:boards|job-boards)(?:\\.eu)?\\.greenhouse\\.io/(?!embed\\b)${TOKEN}`, "i"), build: (m) => ({ kind: "greenhouse", token: m[1] }) },
  { re: new RegExp(`api\\.lever\\.co/v0/postings/${TOKEN}`, "i"), build: (m) => ({ kind: "lever", token: m[1] }) },
  { re: new RegExp(`jobs(?:\\.eu)?\\.lever\\.co/${TOKEN}`, "i"), build: (m) => ({ kind: "lever", token: m[1] }) },
  { re: new RegExp(`api\\.ashbyhq\\.com/posting-api/job-board/${TOKEN}`, "i"), build: (m) => ({ kind: "ashby", token: m[1] }) },
  { re: new RegExp(`jobs\\.ashbyhq\\.com/${TOKEN}`, "i"), build: (m) => ({ kind: "ashby", token: m[1] }) },
  { re: new RegExp(`api\\.smartrecruiters\\.com/v1/companies/${TOKEN}`, "i"), build: (m) => ({ kind: "smartrecruiters", token: m[1] }) },
  { re: new RegExp(`(?:jobs|careers)\\.smartrecruiters\\.com/${TOKEN}`, "i"), build: (m) => ({ kind: "smartrecruiters", token: m[1] }) },
  { re: /\/\/([a-z0-9-]+)\.jobs\.personio\.(?:de|com)/i, build: (m) => ({ kind: "personio", token: m[1].toLowerCase() }) },
  { re: /\/\/([a-z0-9-]+)\.recruitee\.com/i, build: (m) => ({ kind: "recruitee", token: m[1].toLowerCase() }) },
  { re: new RegExp(`apply\\.workable\\.com/(?:api/v\\d/(?:widget/)?accounts/)?${TOKEN}`, "i"), build: (m) => ({ kind: "workable", token: m[1] }) },
  {
    // https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/...  or /wday/cxs/nvidia/Site/jobs
    re: /([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:wday\/cxs\/[a-z0-9-]+\/)?(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9_-]+)/i,
    build: (m) => ({ kind: "workday", token: m[1].toLowerCase(), host: `${m[1].toLowerCase()}.${m[2].toLowerCase()}.myworkdayjobs.com`, site: m[3] }),
  },
];

const IGNORED_TOKENS = new Set(["embed", "jobs", "v1", "api", "js", "static", "assets", "wday", "job", "j"]);

export function detectFromUrl(url: string): AtsRef | null {
  for (const rule of URL_RULES) {
    const m = url.match(rule.re);
    if (m) {
      const ref = rule.build(m);
      const token = ref.kind === "workday" ? ref.site! : ref.token;
      if (!IGNORED_TOKENS.has(token.toLowerCase())) return { ...ref, token: ref.kind === "workday" ? ref.token : ref.token.replace(/[.]+$/, "") };
    }
  }
  return null;
}

/** Scan page HTML for embedded ATS boards / links. Returns the most frequently referenced one. */
export function detectFromHtml(html: string): AtsRef | null {
  const counts = new Map<string, { ref: AtsRef; n: number }>();
  const candidates = html.match(/https?:\/\/[^\s"'<>()\\]+|(?:boards|job-boards)\.greenhouse\.io\/[^\s"'<>]+/gi) ?? [];
  for (const c of candidates) {
    const ref = detectFromUrl(c);
    if (!ref) continue;
    const key = feedKey(ref);
    const cur = counts.get(key);
    counts.set(key, { ref, n: (cur?.n ?? 0) + 1 });
  }
  // Greenhouse embed script without a full URL: Grnhse.Iframe.load / "for=token"
  const embed = html.match(/greenhouse\.io\/embed\/job_board\/js\?for=([\w-]+)/i);
  if (embed && !counts.size) return { kind: "greenhouse", token: embed[1] };
  let best: { ref: AtsRef; n: number } | undefined;
  for (const v of counts.values()) if (!best || v.n > best.n) best = v;
  return best?.ref ?? null;
}

/** Unique key per public feed, so the poller fetches each feed once even if many users follow it. */
export function feedKey(ref: AtsRef): string {
  return ref.kind === "workday" ? `workday:${ref.host}/${ref.site}` : `${ref.kind}:${ref.token.toLowerCase()}`;
}

/** Human-friendly company name from the ATS token: "scale-ai" -> "Scale Ai". */
/** Board IDs whose brand spelling title-casing gets wrong. */
const BRAND: Record<string, string> = {
  openai: "OpenAI", github: "GitHub", gitlab: "GitLab", doordash: "DoorDash", linkedin: "LinkedIn", youtube: "YouTube",
  paypal: "PayPal", hubspot: "HubSpot", mongodb: "MongoDB", scaleai: "Scale AI", deepmind: "DeepMind", tiktok: "TikTok",
  bytedance: "ByteDance", jpmorgan: "JPMorgan", servicenow: "ServiceNow", cockroachlabs: "Cockroach Labs",
  planetscale: "PlanetScale", posthog: "PostHog", huggingface: "Hugging Face", elevenlabs: "ElevenLabs", xai: "xAI",
  nvidia: "NVIDIA", ibm: "IBM", amd: "AMD", sofi: "SoFi", spacex: "SpaceX",
};

export function companyNameFromRef(ref: AtsRef): string {
  const raw = ref.kind === "custom" ? safeHost(ref.token) : ref.token;
  const brand = BRAND[raw.toLowerCase().replace(/[-_.\s]+/g, "")];
  if (brand) return brand;
  return raw.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
}

function safeHost(u: string): string {
  try {
    return new URL(u).hostname.replace(/^(www|careers|jobs)\./, "").split(".")[0];
  } catch {
    return u;
  }
}

/** Split a pasted blob (newlines, commas, spaces) into unique http(s) URLs. */
export function parseUrlList(text: string): string[] {
  const urls = text.match(/https?:\/\/[^\s,;"'<>]+/gi) ?? [];
  const bare = text
    .split(/[\s,;]+/)
    .filter((t) => /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t) && !/^https?:/i.test(t))
    .map((t) => `https://${t}`);
  return [...new Set([...urls, ...bare].map((u) => u.replace(/[).,]+$/, "")))];
}
