/** Outbound HTTP for the poller: identified user agent, timeouts, and conditional requests (ETag). */
import type { FetchJson } from "../../shared/src/index";

export const UA = "EarlybirdJobRadar/0.3 (job alerts; reads public job feeds and careers pages)";

export class HttpError extends Error {
  constructor(
    public status: number,
    url: string,
  ) {
    super(`HTTP ${status} from ${new URL(url).host}`);
  }
}

/**
 * Remember each feed's ETag (per warm instance) and send If-None-Match, so an unchanged feed costs a
 * 304 with no body instead of re-downloading megabytes every 2 minutes.
 */
const etagCache = new Map<string, { etag: string; body: unknown }>();
const ETAG_CACHE_MAX = 500;

export const fetchJson: FetchJson = async (req) => {
  const cacheable = req.method === "GET";
  const cached = cacheable ? etagCache.get(req.url) : undefined;
  const res = await fetch(req.url, {
    method: req.method,
    body: req.body,
    headers: {
      "User-Agent": UA,
      Accept: req.text ? "application/xml, text/xml, */*" : "application/json",
      ...(cached ? { "If-None-Match": cached.etag } : {}),
      ...(req.headers ?? {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 304 && cached) return cached.body;
  if (!res.ok) throw new HttpError(res.status, req.url);
  const body = req.text ? await res.text() : await res.json();
  const etag = res.headers.get("etag");
  if (cacheable && etag) {
    if (etagCache.size >= ETAG_CACHE_MAX) etagCache.delete(etagCache.keys().next().value!);
    etagCache.set(req.url, { etag, body });
  }
  return body;
};

export async function fetchHtml(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, signal: AbortSignal.timeout(15_000), redirect: "follow" });
  if (!res.ok) throw new HttpError(res.status, url);
  return (await res.text()).slice(0, 2_000_000);
}

export async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}
