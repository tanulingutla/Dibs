import type { NewVaultRecord } from "@earlybird/shared";

// ---------------- resume PDF -> text (runs entirely in the browser) ----------------

/** Extract the text of a PDF resume locally. The file never leaves the device. */
export async function pdfToText(file: File): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= Math.min(pdf.numPages, 6); i++) {
    const content = await (await pdf.getPage(i)).getTextContent();
    // Rebuild lines from text runs: a run that ends a line has hasEOL; otherwise join with spaces.
    let line = "";
    const lines: string[] = [];
    for (const item of content.items) {
      if (!("str" in item)) continue;
      line += item.str;
      if (item.hasEOL) {
        lines.push(line.trim());
        line = "";
      } else line += item.str && !item.str.endsWith(" ") ? " " : "";
    }
    if (line.trim()) lines.push(line.trim());
    pages.push(lines.filter(Boolean).join("\n"));
  }
  const text = pages.join("\n\n").replace(/[ \t]+/g, " ").trim();
  if (text.length < 40) throw new Error("Couldn't read text from this PDF (it may be a scanned image). Paste the text instead.");
  return text;
}

// ---------------- GitHub repos -> Vault projects ----------------

export interface GitHubRepo {
  name: string;
  fullName: string;
  description: string;
  url: string;
  homepage: string;
  language: string | null;
  topics: string[];
  stars: number;
  fork: boolean;
  createdAt: string;
  pushedAt: string;
}

async function gh<T>(path: string, accept = "application/vnd.github+json"): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, { headers: { Accept: accept } });
  if (res.status === 404) throw new Error("GitHub user not found.");
  if (res.status === 403 || res.status === 429) throw new Error("GitHub's hourly limit for anonymous requests was reached. Try again later.");
  if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}.`);
  return (accept.includes("raw") ? res.text() : res.json()) as Promise<T>;
}

/** Public, non-fork repos for a username, most recently pushed first. */
export async function listRepos(username: string): Promise<GitHubRepo[]> {
  const user = username.trim().replace(/^@/, "").replace(/^https?:\/\/github\.com\//i, "").split("/")[0];
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(user)) throw new Error("That doesn't look like a GitHub username.");
  type Raw = {
    name: string;
    full_name: string;
    description: string | null;
    html_url: string;
    homepage: string | null;
    language: string | null;
    topics?: string[];
    stargazers_count: number;
    fork: boolean;
    created_at: string;
    pushed_at: string;
  };
  const raw = await gh<Raw[]>(`/users/${encodeURIComponent(user)}/repos?per_page=100&sort=pushed&type=owner`);
  return raw
    .map((r) => ({
      name: r.name,
      fullName: r.full_name,
      description: r.description ?? "",
      url: r.html_url,
      homepage: r.homepage ?? "",
      language: r.language,
      topics: r.topics ?? [],
      stars: r.stargazers_count,
      fork: r.fork,
      createdAt: r.created_at,
      pushedAt: r.pushed_at,
    }))
    .filter((r) => !r.fork);
}

/** README boilerplate that says nothing about what was built. */
const NOISE =
  /install|npm |pip |yarn |clone|license|contribut|badge|sponsor|donat|patreon|supported by|thanks|thank you|special thanks|star (this|the) repo|follow (me|us)|twitter|discord|you probably want|see how|pull request|issues? page|copyright|getting started|prerequisite|run the following|localhost|questions should|warning:|commonjs|esm|deprecated/i;

/** Plain-text sentences from a README (markdown, badges, code and HTML stripped). */
export function readmeSentences(md: string, max = 4): string[] {
  const lines = md
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .split("\n")
    // headings, tables, quotes, rules, checkboxes, link reference definitions, bare URLs
    .filter((l) => !/^\s*(#|\||>|-{3,}|={3,}|[-*+]\s*\[.?\]|\[[^\]]*\]:|https?:\/\/)/.test(l))
    .map((l) => l.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").replace(/[*_`]/g, "").trim())
    .filter((l) => l.length > 0 && !/https?:\/\//.test(l));
  const out: string[] = [];
  for (const line of lines) {
    // Split only at sentence ends followed by whitespace, so "excalidraw.com" or "v2.1" stay intact.
    for (const raw of line.split(/(?<=[.!?])\s+/)) {
      const s = raw.replace(/^[^\p{L}\p{N}]+/u, "").trim();
      if (s.length >= 30 && s.length <= 300 && /[\p{L}]/u.test(s) && !NOISE.test(s)) out.push(s);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/**
 * Build a Vault project from a repo using only what GitHub says: languages, topics, description and
 * README sentences copied verbatim (no AI rewriting, so nothing can be invented).
 */
export async function repoToRecord(repo: GitHubRepo): Promise<NewVaultRecord> {
  const [languages, readme] = await Promise.all([
    gh<Record<string, number>>(`/repos/${repo.fullName}/languages`).catch(() => ({}) as Record<string, number>),
    gh<string>(`/repos/${repo.fullName}/readme`, "application/vnd.github.raw+json").catch(() => ""),
  ]);
  const langs = Object.entries(languages)
    .sort((a, b) => b[1] - a[1])
    .map(([l]) => l)
    .filter((l) => !/^(HTML|CSS|Shell|Makefile|Dockerfile|Batchfile|PowerShell|Procfile)$/i.test(l) || Object.keys(languages).length <= 2)
    .slice(0, 6);
  const topics = repo.topics.map((t) => t.replace(/-/g, " ")).slice(0, 8);
  const stack = [...new Set([...langs, ...topics])].slice(0, 12);
  const title = repo.name.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    kind: "project",
    title: title.slice(0, 200),
    org: "",
    location: "",
    start: repo.createdAt.slice(0, 7),
    end: repo.pushedAt.slice(0, 7),
    stack,
    responsibilities: readmeSentences(readme),
    outcomes: repo.stars >= 5 ? [`${repo.stars} GitHub stars`] : [],
    links: [repo.url, ...(repo.homepage ? [repo.homepage] : [])].slice(0, 10),
    summary: repo.description.slice(0, 2000),
  };
}
