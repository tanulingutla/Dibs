/**
 * Role synonyms: "software engineer" should also catch "SDE", "Software Development Engineer",
 * "Member of Technical Staff" and "Backend Developer". A keyword expands to its whole family when it
 * names (or is named by) one of the family's titles.
 */
export const ROLE_FAMILIES: { name: string; titles: string[] }[] = [
  {
    name: "Software engineering",
    titles: [
      "software engineer", "software engineering", "software developer", "software development engineer", "sde", "swe",
      "member of technical staff", "mts", "application developer", "applications engineer", "programmer",
      "backend engineer", "back end engineer", "back-end engineer", "backend developer", "frontend engineer", "front end engineer",
      "front-end engineer", "frontend developer", "full stack engineer", "fullstack engineer", "full-stack engineer",
      "full stack developer", "fullstack developer", "web developer", "platform engineer", "product engineer",
    ],
  },
  { name: "Frontend", titles: ["frontend engineer", "front end engineer", "front-end engineer", "frontend developer", "front-end developer", "ui engineer", "web developer", "react developer", "javascript developer"] },
  { name: "Backend", titles: ["backend engineer", "back end engineer", "back-end engineer", "backend developer", "back-end developer", "server engineer", "api engineer", "distributed systems engineer"] },
  { name: "Full stack", titles: ["full stack engineer", "fullstack engineer", "full-stack engineer", "full stack developer", "fullstack developer", "full-stack developer"] },
  { name: "Mobile", titles: ["mobile engineer", "mobile developer", "ios engineer", "ios developer", "android engineer", "android developer", "flutter developer"] },
  { name: "Machine learning", titles: ["machine learning engineer", "ml engineer", "ai engineer", "applied ml engineer", "mlops engineer", "deep learning engineer", "applied scientist", "machine learning scientist", "research engineer"] },
  { name: "Data science", titles: ["data scientist", "applied scientist", "research scientist", "machine learning scientist", "decision scientist", "quantitative analyst"] },
  { name: "Data engineering", titles: ["data engineer", "analytics engineer", "big data engineer", "etl developer", "data platform engineer"] },
  { name: "Data analysis", titles: ["data analyst", "business intelligence analyst", "bi analyst", "analytics analyst", "product analyst", "business analyst", "reporting analyst"] },
  { name: "DevOps / SRE", titles: ["devops engineer", "site reliability engineer", "sre", "infrastructure engineer", "cloud engineer", "platform engineer", "systems engineer"] },
  { name: "Security", titles: ["security engineer", "application security engineer", "product security engineer", "cybersecurity engineer", "security analyst", "information security analyst"] },
  { name: "QA / test", titles: ["qa engineer", "test engineer", "sdet", "software engineer in test", "quality engineer", "quality assurance engineer", "automation engineer"] },
  { name: "Embedded", titles: ["embedded engineer", "embedded software engineer", "firmware engineer", "embedded systems engineer"] },
  { name: "Product management", titles: ["product manager", "associate product manager", "apm", "technical product manager", "product owner"] },
  { name: "Design", titles: ["product designer", "ux designer", "ui designer", "ux/ui designer", "ui/ux designer", "interaction designer", "visual designer"] },
  { name: "Solutions / sales engineering", titles: ["solutions engineer", "sales engineer", "solutions architect", "customer engineer", "forward deployed engineer"] },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#/]+/g, " ").trim();

/** Expand role keywords with their family's other titles (keeps the originals first, deduped). */
export function expandRoles(keywords: string[]): string[] {
  const out = new Set(keywords.map((k) => k.trim()).filter(Boolean));
  for (const k of keywords) {
    const nk = norm(k);
    if (!nk) continue;
    for (const fam of ROLE_FAMILIES) {
      // "software engineer" -> the family; "engineer" alone is too broad to expand.
      if (fam.titles.some((t) => norm(t) === nk)) fam.titles.forEach((t) => out.add(t));
    }
  }
  return [...out];
}

/** Families a keyword list touches (for showing "also matching" in the UI). */
export function roleFamiliesFor(keywords: string[]): string[] {
  const nks = keywords.map(norm);
  return ROLE_FAMILIES.filter((f) => f.titles.some((t) => nks.includes(norm(t)))).map((f) => f.name);
}
