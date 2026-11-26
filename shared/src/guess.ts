/**
 * Best-effort prefill for "Use current tab": company from well-known ATS URLs, role from the page title.
 * Users always review and edit before saving, so this only needs to be helpful, not perfect.
 */

const ATS_COMPANY_PATTERNS: RegExp[] = [
  /^https?:\/\/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([\w-]+)/i,
  /^https?:\/\/jobs(?:\.eu)?\.lever\.co\/([\w-]+)/i,
  /^https?:\/\/jobs\.ashbyhq\.com\/([\w.-]+)/i,
  /^https?:\/\/([\w-]+)\.wd\d+\.myworkdayjobs\.com/i,
  /^https?:\/\/apply\.workable\.com\/([\w-]+)/i,
  /^https?:\/\/jobs\.smartrecruiters\.com\/([\w-]+)/i,
];

function titleCase(slug: string): string {
  return slug
    .replace(/[-_.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function companyFromUrl(url: string): string {
  for (const re of ATS_COMPANY_PATTERNS) {
    const m = url.match(re);
    if (m?.[1]) return titleCase(m[1]);
  }
  try {
    const host = new URL(url).hostname.replace(/^(www|careers|jobs|boards)\./, "");
    return titleCase(host.split(".")[0] ?? "");
  } catch {
    return "";
  }
}

const NOISE = /^(job application for|apply for|careers?|jobs?|greenhouse|lever|ashby|workday|linkedin)$/i;

/** "Job Application for Senior SWE at Acme" / "Senior SWE - Acme | Lever" -> { title, company } */
export function guessFromTab(url: string, pageTitle: string): { company: string; title: string } {
  let company = companyFromUrl(url);
  let t = pageTitle.replace(/^job application for\s+/i, "").trim();

  const at = t.match(/^(.*?)\s+at\s+(.+?)(?:\s*[|–—-]\s*.*)?$/i);
  if (at) {
    t = at[1];
    company ||= at[2].trim();
    if (!companyFromUrlIsAts(url)) company = at[2].trim();
  } else {
    const parts = t.split(/\s+[|–—-]\s+/).map((p) => p.trim()).filter((p) => p && !NOISE.test(p));
    if (parts.length >= 2) {
      // Prefer the part that is NOT the company as the title.
      const idx = parts.findIndex((p) => p.toLowerCase() === company.toLowerCase());
      if (idx >= 0) parts.splice(idx, 1);
      t = parts[0];
    } else if (parts.length === 1) {
      t = parts[0];
    }
  }
  return { company, title: t.trim() };
}

function companyFromUrlIsAts(url: string) {
  return ATS_COMPANY_PATTERNS.some((re) => re.test(url));
}
