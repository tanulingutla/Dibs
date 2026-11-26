import { containsTerm, type NormalizedJob } from "@earlybird/shared";
import { runAI, type AiMeta, type JsonSchema } from "./hybrid";
import { rcPrompt } from "../firebase/remoteConfig";
import { IS_EXTENSION } from "../config";

/**
 * AI fallback for careers sites without a public ATS feed.
 * Honesty/safety by construction: the model only chooses from NUMBERED links that exist on the page.
 * It never writes a URL, so every job link is an official link from the company's own site.
 */

interface PageLink {
  text: string;
  href: string;
}
interface PageSnapshot {
  text: string;
  links: PageLink[];
}

const MAX_LINKS = 120;
const MAX_TEXT = 4000;
const NAV = /^(home|about|blog|press|news|login|log in|sign in|sign up|privacy|terms|cookies?|contact|faq|help|support|careers?|jobs|benefits|culture|team|life at|apply now|learn more|read more|see all|view all|next|previous|back|menu|search)$/i;

/** Read the live DOM of an open tab when possible (handles JS-rendered job boards). */
async function snapshotFromOpenTab(url: string): Promise<PageSnapshot | null> {
  if (!IS_EXTENSION) return null;
  const origin = new URL(url).origin;
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find((t) => t.url?.startsWith(origin)) ?? null;
  if (!tab?.id) return null;
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => ({
      text: document.body?.innerText ?? "",
      links: Array.from(document.querySelectorAll("a[href]")).map((a) => ({
        text: ((a as HTMLAnchorElement).innerText || a.textContent || "").trim(),
        href: (a as HTMLAnchorElement).href,
      })),
    }),
  });
  return (res?.result as PageSnapshot) ?? null;
}

async function snapshotFromFetch(url: string): Promise<PageSnapshot> {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`Couldn't load ${new URL(url).host} (HTTP ${res.status})`);
  const html = await res.text();
  const docu = new DOMParser().parseFromString(html, "text/html");
  docu.querySelectorAll("script,style,noscript").forEach((n) => n.remove());
  const links = Array.from(docu.querySelectorAll("a[href]")).map((a) => {
    let href = a.getAttribute("href") ?? "";
    try {
      href = new URL(href, url).href;
    } catch {
      href = "";
    }
    return { text: (a.textContent ?? "").replace(/\s+/g, " ").trim(), href };
  });
  return { text: (docu.body?.textContent ?? "").replace(/\s+/g, " "), links };
}

function rootDomain(host: string) {
  return host.split(".").slice(-2).join(".");
}

const ATS_HOSTS = /(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workable\.com|smartrecruiters\.com|icims\.com|jobvite\.com|bamboohr\.com|recruitee\.com|teamtailor\.com|breezy\.hr|personio\.\w+)$/i;

/** Keep links that could be job postings: same company domain (or a known ATS), real text, not nav. */
export function candidateLinks(pageUrl: string, links: PageLink[]): PageLink[] {
  const base = rootDomain(new URL(pageUrl).hostname);
  const seen = new Set<string>();
  const out: PageLink[] = [];
  for (const l of links) {
    const text = l.text.replace(/\s+/g, " ").trim();
    if (text.length < 4 || text.length > 140 || NAV.test(text)) continue;
    let u: URL;
    try {
      u = new URL(l.href);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    if (rootDomain(u.hostname) !== base && !ATS_HOSTS.test(u.hostname)) continue;
    u.hash = "";
    const key = u.href;
    if (seen.has(key) || key === pageUrl) continue;
    seen.add(key);
    out.push({ text, href: key });
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

const SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    jobs: {
      type: "array",
      maxItems: 60,
      items: {
        type: "object",
        properties: {
          link: { type: "integer", description: "The number of the link that opens this job posting" },
          title: { type: "string" },
          location: { type: "string" },
        },
        required: ["link", "title", "location"],
      },
    },
  },
  required: ["jobs"],
};

const SYSTEM = `You read a company careers page. You are given numbered links found on the page.
Return ONLY links that open an individual job posting (a specific role), not categories, departments, or navigation.
Use the link text as the title (you may drop location or team suffixes). Location: from the link text or nearby page text, else "".
Never invent links; refer to them only by number.`;

export async function scanCareersPage(url: string): Promise<{ jobs: NormalizedJob[]; meta: AiMeta; linksConsidered: number }> {
  const snap = (await snapshotFromOpenTab(url).catch(() => null)) ?? (await snapshotFromFetch(url));
  const links = candidateLinks(url, snap.links);
  if (!links.length) throw new Error("No candidate job links found on that page. If it loads jobs with JavaScript, open it in a tab and scan again.");

  const list = links.map((l, i) => `[${i + 1}] ${l.text}`).join("\n");
  const res = await runAI<{ jobs: { link: number; title: string; location: string }[] }>({
    task: "scan_careers_page",
    system: rcPrompt("scan_careers_page", SYSTEM),
    prompt: `Page: ${url}\n\nPage text (excerpt):\n${snap.text.slice(0, MAX_TEXT)}\n\nLinks:\n${list}`,
    schema: SCHEMA,
  });

  const jobs: NormalizedJob[] = [];
  const used = new Set<number>();
  for (const j of res.data.jobs ?? []) {
    const link = links[j.link - 1];
    if (!link || used.has(j.link)) continue; // invalid index -> dropped, never trusted
    used.add(j.link);
    // Title must be grounded in the link text; otherwise fall back to the link text itself.
    const title = j.title && link.text.toLowerCase().includes(j.title.toLowerCase().slice(0, 12)) ? j.title : link.text;
    const location = j.location && containsTerm(snap.text, j.location) ? j.location : "";
    jobs.push({
      externalId: link.href,
      title: title.trim(),
      location,
      department: "",
      remote: /\bremote\b/i.test(`${title} ${location}`),
      url: link.href,
      applyUrl: link.href,
      postedAt: null,
      postedAtPrecision: "unknown",
      description: "",
    });
  }
  return { jobs, meta: res, linksConsidered: links.length };
}
