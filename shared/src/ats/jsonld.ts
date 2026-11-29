/**
 * Career pages that don't use a known job system often still publish machine-readable postings:
 * schema.org JobPosting JSON-LD (the format Google for Jobs reads). We read that without AI:
 *  1. the careers page itself may embed JobPosting / ItemList data, or
 *  2. it links to individual job pages that each embed one JobPosting.
 */
import { clip, decodeEntities, htmlToText } from "./text";
import { MAX_DESCRIPTION_CHARS, type NormalizedJob } from "./types";

type Json = Record<string, unknown>;

function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    try {
      out.push(JSON.parse(m[1].trim()));
    } catch {
      // Some sites emit slightly broken JSON-LD; skip those blocks.
    }
  }
  return out;
}

/** Flatten @graph / arrays / ItemList wrappers into JobPosting objects. */
function collectPostings(node: unknown, out: Json[] = []): Json[] {
  if (Array.isArray(node)) node.forEach((n) => collectPostings(n, out));
  else if (node && typeof node === "object") {
    const o = node as Json;
    const type = ([] as unknown[]).concat(o["@type"] ?? []).map(String);
    if (type.includes("JobPosting")) out.push(o);
    if (o["@graph"]) collectPostings(o["@graph"], out);
    if (o.itemListElement) collectPostings(o.itemListElement, out);
    if (o.item) collectPostings(o.item, out);
  }
  return out;
}

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

function locationOf(p: Json): string {
  const locs = ([] as unknown[]).concat(p.jobLocation ?? []);
  const parts = locs.map((l) => {
    const a = ((l as Json)?.address ?? {}) as Json;
    return [str(a.addressLocality), str(a.addressRegion), typeof a.addressCountry === "object" ? str((a.addressCountry as Json).name) : str(a.addressCountry)]
      .filter(Boolean)
      .join(", ");
  });
  return [...new Set(parts.filter(Boolean))].join(" · ");
}

function absolute(url: string, base: string): string | null {
  try {
    const u = new URL(url, base);
    return /^https?:$/.test(u.protocol) ? u.href.replace(/#.*$/, "") : null;
  } catch {
    return null;
  }
}

/** JobPostings embedded in a page. `pageUrl` is used when a posting has no url of its own. */
export function jobsFromJsonLd(html: string, pageUrl: string): NormalizedJob[] {
  const postings = jsonLdBlocks(html).flatMap((b) => collectPostings(b));
  const seen = new Set<string>();
  const jobs: NormalizedJob[] = [];
  for (const p of postings) {
    const title = decodeEntities(str(p.title) || str(p.name)).trim();
    if (!title) continue;
    const url = absolute(str(p.url) || str((p as Json)["@id"]), pageUrl) ?? pageUrl;
    const ident = p.identifier as Json | string | undefined;
    const idValue = typeof ident === "object" && ident ? str(ident.value) : str(ident);
    const externalId = idValue ? `${idValue}` : url;
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    const location = locationOf(p);
    const posted = Date.parse(str(p.datePosted));
    const remote = /telecommute/i.test(str(p.jobLocationType)) || /\bremote\b/i.test(`${title} ${location}`);
    jobs.push({
      externalId,
      title,
      location: remote && !location ? "Remote" : location,
      department: "",
      remote,
      url,
      applyUrl: absolute(str((p as Json).directApply === true ? url : ""), pageUrl) ?? url,
      postedAt: Number.isFinite(posted) ? posted : null,
      postedAtPrecision: Number.isFinite(posted) ? (/T\d/.test(str(p.datePosted)) ? "exact" : "day") : "unknown",
      description: clip(htmlToText(decodeEntities(str(p.description))), MAX_DESCRIPTION_CHARS),
    });
  }
  return jobs;
}

const JOB_PATH = /\/(jobs?|careers?|positions?|openings?|opportunities|vacanc(y|ies)|roles?|postings?)\/[^?#]*[a-z0-9]/i;
const NOT_JOB = /\/(search|filter|categor(y|ies)|teams?|departments?|locations?|benefits|culture|students|life|about|blog|faq|login|apply-now|events?)\/?(\?|#|$)/i;

/** Same-site links that look like individual job pages (for sites that only link out to postings). */
export function jobLinks(html: string, pageUrl: string, max = 200): string[] {
  let host: string;
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, "");
  } catch {
    return [];
  }
  const out = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) {
    const u = absolute(decodeEntities(m[1]), pageUrl);
    if (!u) continue;
    const url = new URL(u);
    const sameSite = url.hostname.replace(/^www\./, "").endsWith(host) || host.endsWith(url.hostname.replace(/^www\./, ""));
    if (!sameSite || u === pageUrl || NOT_JOB.test(url.pathname) || !JOB_PATH.test(url.pathname)) continue;
    if (/(stor(y|ies)|blog|news|press|podcast|webinar|employee)/i.test(url.pathname)) continue;
    // A job page path usually ends in an id or a slug with several words.
    const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
    if (!/\d{3,}/.test(last) && last.split("-").length < 3) continue;
    out.add(url.href);
    if (out.size >= max) break;
  }
  return [...out];
}
