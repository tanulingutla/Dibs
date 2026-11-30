import { describe, expect, it } from "vitest";
import { analyzePosting, degree, levelFromTitle, salary, sponsorship, workplace } from "./posting";
import { experienceYears, passesMinMatch, quickFit } from "./fit";
import { evidenceFor, relatedSkills } from "./skills";
import { expandRoles } from "./ats/roles";
import { matchesFilters } from "./ats/match";
import { recruitee, smartrecruiters, workable } from "./ats/adapters";
import { detectFromUrl } from "./ats/detect";
import type { VaultRecord } from "./honesty";
import srFixture from "./ats/fixtures/smartrecruiters-boschgroup.json";
import rcFixture from "./ats/fixtures/recruitee-bunq.json";
import wkFixture from "./ats/fixtures/workable-huggingface.json";

const rec = (id: string, over: Partial<VaultRecord> = {}): VaultRecord => ({
  id, kind: "project", title: id, org: "", location: "", start: "2025", end: "2025",
  stack: [], responsibilities: [], outcomes: [], links: [], summary: "", updatedAt: 0, ...over,
});

const POSTING = `About the role
You will build APIs for our payments platform.

Requirements
- 2+ years of professional experience with Python or Java
- Strong SQL and PostgreSQL skills
- Bachelor's degree in Computer Science or related field

Nice to have
- Kafka
- Experience with Kubernetes

Benefits
- Docker swag
Salary: $120,000 - $150,000 per year. We are unable to sponsor visas for this role. This is a hybrid role in NYC.`;

describe("analyzePosting", () => {
  const a = analyzePosting({ title: "Software Engineer II", location: "New York", description: POSTING });
  it("separates required from preferred and ignores benefits", () => {
    expect(a.required.map((s) => s.toLowerCase())).toEqual(expect.arrayContaining(["python", "java", "postgresql"]));
    expect(a.preferred.map((s) => s.toLowerCase())).toEqual(expect.arrayContaining(["kafka", "kubernetes"]));
    expect([...a.required, ...a.preferred].map((s) => s.toLowerCase())).not.toContain("docker");
  });
  it("reads years, degree, level, salary, sponsorship and setup", () => {
    expect(a.yearsMin).toBe(2);
    expect(a.degree).toBe("bachelor");
    expect(a.level).toBe("mid");
    expect(a.salary).toEqual({ min: 120000, max: 150000, currency: "USD", period: "year" });
    expect(a.sponsorship).toBe("no");
    expect(a.workplace).toBe("hybrid");
  });
  it("handles inline 'is a plus' within one paragraph", () => {
    const b = analyzePosting({ title: "Engineer", description: "You will build React apps on PostgreSQL. Experience with Docker is a plus." });
    expect(b.required.map((s) => s.toLowerCase())).toEqual(["react", "postgresql"]);
    expect(b.preferred.map((s) => s.toLowerCase())).toEqual(["docker"]);
  });
  it("detail parsers", () => {
    expect(sponsorship("Visa sponsorship is available for this role.")).toBe("yes");
    expect(sponsorship("Candidates must be authorized to work without sponsorship.")).toBe("no");
    expect(sponsorship("Great team.")).toBeNull();
    expect(salary("$45 - $55 per hour")).toEqual({ min: 45, max: 55, currency: "USD", period: "hour" });
    expect(salary("£60k–£75k")).toEqual({ min: 60000, max: 75000, currency: "GBP", period: "year" });
    expect(salary("401k match")).toBeNull();
    expect(degree("MS or PhD preferred")).toBe("master");
    expect(levelFromTitle("Software Engineering Intern, Summer 2027")).toBe("intern");
    expect(levelFromTitle("New Grad Software Engineer")).toBe("entry");
    expect(levelFromTitle("Senior Backend Engineer")).toBe("senior");
    expect(levelFromTitle("Engineering Manager")).toBe("lead");
    expect(workplace("Engineer (Remote)", "", "")).toBe("remote");
  });
});

describe("role synonyms", () => {
  it("expands a role into its family", () => {
    const r = expandRoles(["software engineer"]);
    expect(r).toEqual(expect.arrayContaining(["sde", "member of technical staff", "backend developer"]));
    expect(expandRoles(["engineer"])).toEqual(["engineer"]);
  });
  it("matches synonym titles", () => {
    const f = { titleKeywords: ["software engineer"], excludeKeywords: ["senior"], locations: [] };
    const j = (title: string) => ({ title, location: "", remote: false });
    expect(matchesFilters(j("SDE I, Payments"), f)).toBe(true);
    expect(matchesFilters(j("Member of Technical Staff"), f)).toBe(true);
    expect(matchesFilters(j("Software Engineering Intern"), f)).toBe(true);
    expect(matchesFilters(j("Senior SDE"), f)).toBe(false);
    expect(matchesFilters(j("Account Executive"), f)).toBe(false);
  });
});

describe("related skills", () => {
  it("gives half credit through the skill graph", () => {
    expect(relatedSkills("PostgreSQL")).toContain("mysql");
    const e = evidenceFor("PostgreSQL", [rec("Shop", { stack: ["MySQL"] })]);
    expect(e).toEqual({ skill: "PostgreSQL", kind: "related", via: "MySQL", proof: ["Shop"] });
  });
});

describe("overall fit", () => {
  const records = [
    rec("API intern", { kind: "experience", start: "2025-06", end: "2025-08", stack: ["Python", "MySQL"] }),
    rec("Ride app", { stack: ["Java", "Kafka"] }),
  ];
  it("weights required skills, partial credit, experience and level", () => {
    const f = quickFit({ title: "Software Engineer II", description: POSTING }, records, { skills: [], seniority: "entry" });
    expect(f.covered.map((s) => s.toLowerCase())).toEqual(expect.arrayContaining(["python", "java", "kafka"]));
    expect(f.related.map((r) => r.skill.toLowerCase())).toEqual(expect.arrayContaining(["postgresql"]));
    expect(f.checks.find((c) => c.label === "Experience")?.status).toBe("bad");
    expect(f.checks.find((c) => c.label === "Level")?.status).toBe("warn");
    expect(f.overallPct).toBeGreaterThan(0);
    expect(f.overallPct!).toBeLessThan(f.matchPct!);
  });
  it("blocks when sponsorship is needed but not offered", () => {
    const f = quickFit({ title: "Software Engineer II", description: POSTING }, records, { skills: [], needsSponsorship: true });
    expect(f.blocked).toMatch(/sponsor/);
    expect(f.overallPct).toBe(0);
    expect(passesMinMatch(f, 0)).toBe(false);
  });
  it("counts experience years with overlaps merged", () => {
    const y = experienceYears(
      [
        rec("a", { kind: "experience", start: "2024-01", end: "2024-12" }),
        rec("b", { kind: "experience", start: "2024-06", end: "2025-05" }),
        rec("p", { kind: "project", start: "2020", end: "2025" }),
      ],
      Date.UTC(2026, 0, 1),
    );
    expect(y).toBe(1.4);
  });
});

describe("new job systems", () => {
  it("parses SmartRecruiters, Recruitee and Workable feeds", () => {
    const sr = smartrecruiters.parse(srFixture, { kind: "smartrecruiters", token: "BoschGroup" }, 0, 0);
    expect(sr.jobs.length).toBe(2);
    expect(sr.jobs[0].url).toMatch(/^https:\/\/jobs\.smartrecruiters\.com\/BoschGroup\//);
    expect(sr.nextPage).toBeUndefined();
    const rc = recruitee.parse(rcFixture, { kind: "recruitee", token: "bunq" }, 0, 0);
    expect(rc.jobs[0].postedAt).toBeGreaterThan(0);
    expect(rc.jobs[0].description.length).toBeGreaterThan(100);
    const wk = workable.parse(wkFixture, { kind: "workable", token: "huggingface" }, 0, 0);
    expect(wk.jobs[0].applyUrl).toMatch(/apply\.workable\.com\/j\/\w+\/apply/);
    expect(wk.jobs[0].postedAtPrecision).toBe("day");
  });
  it("detects them from URLs", () => {
    expect(detectFromUrl("https://jobs.smartrecruiters.com/Visa/123")).toEqual({ kind: "smartrecruiters", token: "Visa" });
    expect(detectFromUrl("https://bunq.recruitee.com/o/x")).toEqual({ kind: "recruitee", token: "bunq" });
    expect(detectFromUrl("https://apply.workable.com/j/81B46579FE")).toBeNull();
    expect(detectFromUrl("https://apply.workable.com/huggingface/")).toEqual({ kind: "workable", token: "huggingface" });
  });
});

import { readFileSync } from "node:fs";
import { personio } from "./ats/adapters";
import { jobLinks, jobsFromJsonLd } from "./ats/jsonld";

describe("Personio XML feed", () => {
  it("parses positions with descriptions and offices", () => {
    const xml = readFileSync(new URL("./ats/fixtures/personio-personio.xml", import.meta.url), "utf8");
    const { jobs } = personio.parse(xml, { kind: "personio", token: "personio" }, 0, 0);
    expect(jobs.length).toBe(2);
    expect(jobs[0].url).toMatch(/^https:\/\/personio\.jobs\.personio\.de\/job\/\d+$/);
    expect(jobs[0].postedAt).toBeGreaterThan(0);
    expect(jobs[0].location.length).toBeGreaterThan(0);
  });
});

describe("careers pages (schema.org JobPosting)", () => {
  const page = `<html><head><script type="application/ld+json">
    {"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Acme"},
      {"@type":"JobPosting","title":"Backend Engineer &amp; API","datePosted":"2026-11-28T10:00:00Z","identifier":{"value":"A-17"},
       "url":"/careers/backend-engineer-a17","jobLocation":{"address":{"addressLocality":"Austin","addressRegion":"TX","addressCountry":"US"}},
       "description":"<p>Build services in <b>Go</b> and PostgreSQL.</p>"}]}
  </script><script type="application/ld+json">{ broken json </script></head></html>`;
  it("reads postings embedded in a page", () => {
    const [j] = jobsFromJsonLd(page, "https://acme.com/careers");
    expect(j.title).toBe("Backend Engineer & API");
    expect(j.externalId).toBe("A-17");
    expect(j.url).toBe("https://acme.com/careers/backend-engineer-a17");
    expect(j.location).toBe("Austin, TX, US");
    expect(j.postedAtPrecision).toBe("exact");
    expect(j.description).toContain("PostgreSQL");
  });
  it("finds links to individual job pages, skipping navigation", () => {
    const html = `<a href="/jobs/8794741-risk-officer">Risk</a><a href="/jobs/search">Search</a><a href="https://other.com/jobs/1234">x</a>
      <a href="/careers/life">Life</a><a href="/jobs/senior-data-platform-engineer">Data</a><a href="/about">About</a>`;
    expect(jobLinks(html, "https://jobs.lunar.app/jobs")).toEqual([
      "https://jobs.lunar.app/jobs/8794741-risk-officer",
      "https://jobs.lunar.app/jobs/senior-data-platform-engineer",
    ]);
  });
});

import { deslop, SLOP_WORDS } from "./style";

describe("deslop", () => {
  it("replaces filler and drops unsupported result clauses", () => {
    expect(deslop("Leveraged React to successfully build a robust dashboard, ensuring seamless scalability across teams.", "Built a React dashboard for fleet telemetry"))
      .toBe("Used React to build a dashboard.");
    expect(deslop("Spearheaded migration — in order to cut costs 🚀", "")).toBe("Led migration, to cut costs");
  });
  it("keeps a result clause the source actually states", () => {
    const src = "Moved jobs to Kubernetes, reducing deploy time from 30 to 5 minutes";
    expect(deslop("Moved batch jobs to Kubernetes, reducing deploy time from 30 to 5 minutes.", src)).toContain("reducing deploy time");
  });
  it("leaves plain bullets alone", () => {
    const b = "Wrote integration tests in Jest for the billing API.";
    expect(deslop(b, b)).toBe(b);
    expect(SLOP_WORDS.test(b)).toBe(false);
  });
});

import { backoffMinutes, diffFeed, isGone } from "./feedstate";
import { buildNewJobsEmail as buildEmail } from "./radar";

describe("shared feed poller decisions", () => {
  const j = (id: string) => ({ externalId: id });
  it("first look is a baseline: nothing is new, everything is remembered", () => {
    const d = diffFeed(null, [j("a"), j("b")], ["link1"]);
    expect(d.fresh).toEqual([]);
    expect(d.nextSeen).toEqual(["a", "b", "link1"]);
  });
  it("only unseen postings are new; history is kept and capped", () => {
    const d = diffFeed(["a", "old"], [j("a"), j("c")], [], 3);
    expect(d.fresh.map((x) => x.externalId)).toEqual(["c"]);
    expect(d.nextSeen).toEqual(["a", "c", "old"]);
    expect(diffFeed(["a", "b", "c"], [j("d")], [], 2).nextSeen).toEqual(["d", "a"]);
  });
  it("a posting that disappears and comes back is not re-alerted", () => {
    const after = diffFeed(["a", "b"], [j("a")]).nextSeen; // b temporarily missing (partial feed)
    expect(diffFeed(after, [j("a"), j("b")]).fresh).toEqual([]);
  });
  it("backs off on errors and retires dead boards", () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(backoffMinutes)).toEqual([2, 4, 8, 16, 32, 60, 60]);
    expect(isGone(404, 2)).toBe(false);
    expect(isGone(404, 3)).toBe(true);
    expect(isGone(500, 9)).toBe(false);
  });
  it("alert emails carry an unsubscribe link and point to the rest", () => {
    const job = { title: "SWE", company: "Acme", location: "", applyUrl: "https://x.co/a", url: "https://x.co", postedAt: null, postedAtPrecision: "unknown" } as never;
    const m = buildEmail("a@b.co", [{ id: "j1", job }], 0, "https://app.example", {}, { unsubscribeUrl: "https://app.example/api/unsubscribe?u=1&t=x", more: 4 });
    expect(m.message.text).toContain("Unsubscribe from job alerts: https://app.example/api/unsubscribe?u=1&t=x");
    expect(m.message.html).toContain(">Unsubscribe</a>");
    expect(m.message.html).toContain("4 more matching jobs");
  });
});

import { isFresh, MAX_POSTING_AGE_MS, planPoll as plan2 } from "./radar";

describe("freshness window (1 minute to 2 days)", () => {
  const H = 3_600_000;
  const now = 1_000 * H;
  const job = (id: string, postedAt: number | null) =>
    ({ externalId: id, title: "Software Engineer", location: "", department: "", remote: false, url: "https://x.co/" + id, applyUrl: "https://x.co/" + id, postedAt, postedAtPrecision: postedAt ? "exact" : "unknown", description: "" }) as never;
  const filters = { titleKeywords: ["software engineer"], excludeKeywords: [], locations: [] };
  const company = (seenIds: string[] | null) => ({ name: "Acme", ats: { kind: "greenhouse" as const, token: "acme" }, careersUrl: "https://x.co", seenIds });

  it("isFresh", () => {
    expect(isFresh(now - 47 * H, now)).toBe(true);
    expect(isFresh(now - 49 * H, now)).toBe(false);
    expect(isFresh(null, now)).toBe(false);
    expect(isFresh(null, now, MAX_POSTING_AGE_MS, true)).toBe(true);
  });
  it("first look keeps only roles posted in the last 2 days", () => {
    const p = plan2("c", company(null), [job("new", now - 3 * H), job("old", now - 30 * 24 * H), job("undated", null)], filters, now, { maxAgeMs: MAX_POSTING_AGE_MS });
    expect(p.upserts.map((u) => u.job.externalId)).toEqual(["new"]);
  });
  it("a newly listed but old posting is not news; an undated new one is", () => {
    const p = plan2("c", company(["a"]), [job("a", now - H), job("reposted", now - 10 * 24 * H), job("undated", null), job("b", now - 60_000)], filters, now, { maxAgeMs: MAX_POSTING_AGE_MS });
    expect(p.newMatches.map((u) => u.job.externalId).sort()).toEqual(["b", "undated"]);
  });
});

import { autoResumeText, buildAutoResume } from "./autoresume";
import { sourceLines as srcLines } from "./honesty";

describe("automatic resume for a role (word for word from Experience)", () => {
  const recs: VaultRecord[] = [
    rec("intern", { kind: "experience", title: "Software Engineer Intern", org: "Acme", start: "2025-06", end: "2025-08", stack: ["Python", "PostgreSQL"], responsibilities: ["Built a Python service for billing", "Wrote onboarding docs", "Tuned PostgreSQL queries for reports"] }),
    rec("ta", { kind: "experience", title: "Teaching Assistant", org: "State U", start: "2024-01", end: "2024-12", stack: [], responsibilities: ["Graded weekly labs"] }),
    rec("ml", { title: "Image classifier", stack: ["PyTorch"], responsibilities: ["Trained a CNN on 10k images"] }),
    rec("api", { title: "Orders API", stack: ["Java", "Kafka"], responsibilities: ["Designed REST endpoints in Java", "Published order events to Kafka"] }),
    rec("deg", { kind: "education", title: "B.S. Computer Science", org: "State U", start: "2022", end: "2026", stack: [] }),
  ];
  const fit = quickFit({ title: "Backend Engineer", description: "Requirements: Python, Java, Kafka and PostgreSQL." }, recs, { skills: [] });
  const r = buildAutoResume({ title: "Backend Engineer", company: "Acme" }, fit, recs, { name: "Sam Lee", email: "sam@example.com" });

  it("copies lines word for word and never adds any", () => {
    for (const e of [...r.experience, ...r.projects, ...r.education]) {
      const src = srcLines(recs.find((x) => x.id === e.recordId)!);
      for (const l of e.lines) expect(src).toContain(l);
    }
  });
  it("puts relevant projects first, fills leftover space with the rest, and keeps work history", () => {
    // The relevant project first; others only fill leftover space after it.
    expect(r.projects.map((p) => p.recordId)).toEqual(["api", "ml"]);
    expect(r.experience.map((e) => e.recordId)).toEqual(["intern", "ta"]);
    expect(r.education.map((e) => e.recordId)).toEqual(["deg"]);
  });
  it("prefers lines that mention the posting's skills, keeping their order", () => {
    const busy = rec("busy", { kind: "experience", title: "Engineer", org: "Co", start: "2023", end: "2024", stack: ["Python"],
      responsibilities: ["Ran standups", "Wrote Python ETL jobs", "Organized offsites", "Mentored interns", "Moved reports to PostgreSQL", "Planned sprints"] });
    const r2 = buildAutoResume({ title: "x", company: "y" }, fit, [busy], { name: "n", email: "e" });
    // Plenty of room on the page: every line is kept, in the original order.
    expect(r2.experience[0].lines).toEqual(["Ran standups", "Wrote Python ETL jobs", "Organized offsites", "Mentored interns", "Moved reports to PostgreSQL", "Planned sprints"]);
  });
  it("lists only skills the chosen entries show", () => {
    expect(r.skills).toEqual(expect.arrayContaining(["Python", "Java", "Kafka", "PostgreSQL"]));
    expect(r.skills).not.toContain("PyTorch");
    expect(autoResumeText(r)).toContain("Orders API");
  });
});

import { parseResumeText } from "./resumeparse";

describe("reading a resume without AI", () => {
  const text = `Sam Lee
sam@example.com | (555) 010-0000 | github.com/samlee

EXPERIENCE
Software Engineer Intern, Acme Corp        Jun 2025 – Aug 2025
Remote
• Built a Python service that reconciles billing records
• Moved nightly reports to PostgreSQL views

Teaching Assistant | State University | Jan 2024 - Dec 2024
- Graded weekly labs for 120 students

PROJECTS
Orders API
• Designed REST endpoints in Java with Spring
• Published order events to Kafka

EDUCATION
B.S. Computer Science, State University    Expected May 2026

SKILLS
Python, Java, SQL`;
  const recs = parseResumeText(text);

  it("splits sections and entries", () => {
    expect(recs.map((r) => [r.kind, r.title])).toEqual([
      ["experience", "Software Engineer Intern"],
      ["experience", "Teaching Assistant"],
      ["project", "Orders API"],
      ["education", "B.S. Computer Science"],
    ]);
  });
  it("reads orgs and dates", () => {
    expect(recs[0]).toMatchObject({ org: "Acme Corp", start: "2025-06", end: "2025-08" });
    expect(recs[1]).toMatchObject({ org: "State University", start: "2024-01", end: "2024-12" });
    expect(recs[3]).toMatchObject({ org: "State University", end: "2026-05" });
  });
  it("copies lines word for word and only names skills the entry mentions", () => {
    expect(recs[0].responsibilities).toEqual(["Built a Python service that reconciles billing records", "Moved nightly reports to PostgreSQL views"]);
    expect(recs[0].stack.map((s) => s.toLowerCase())).toEqual(expect.arrayContaining(["python", "postgresql"]));
    expect(recs[2].stack.map((s) => s.toLowerCase())).toEqual(expect.arrayContaining(["java", "kafka"]));
    expect(recs[1].stack).toEqual([]);
  });
});

import { DEFAULT_RESUME_STYLE as RS, formatRange as fmtRange, normalizeStyle, pageMetrics as pm, planPage } from "./resumestyle";

describe("filling one page", () => {
  it("keeps skill-relevant lines first when space is short, and gives everyone a minimum", () => {
    const keep = planPage(
      [
        { id: "a", priority: 10, lines: ["a1", "a2", "a3", "a4"], headerLines: 1 },
        { id: "b", priority: 1, lines: ["b1", "b2", "b3"], headerLines: 1 },
      ],
      8,
      90,
      2,
    );
    expect([keep.get("a"), keep.get("b")]).toEqual([4, 2]);
  });
  it("fits more on the page with a smaller font", () => {
    expect(pm({ ...RS, bodySize: 10 }, { sections: 3 }).budget).toBeGreaterThan(pm({ ...RS, bodySize: 12 }, { sections: 3 }).budget);
  });
  it("formats dates the way the user's resume does", () => {
    expect(fmtRange("2025-06", "present", "Mon YYYY")).toBe("Jun 2025 – Present");
    expect(fmtRange("2025-06", "2025-08", "MM/YYYY")).toBe("06/2025 – 08/2025");
    expect(fmtRange("2022", "2026", "Month YYYY")).toBe("2022 – 2026");
  });
  it("cleans stored styles", () => {
    const st = normalizeStyle({ bodySize: 40, bullet: "->>>", sectionOrder: ["education", "bogus" as never] });
    expect(st.bodySize).toBe(RS.bodySize);
    expect(st.bullet).toBe("•");
    expect(st.sectionOrder).toEqual(["education", "experience", "project", "skills"]);
  });
});

import { applicationForm, fieldKey, pickOption, planForm, EMPTY_APPLY_ANSWERS } from "./autoapply";

describe("auto-apply form planning", () => {
  const person = { firstName: "Sam", lastName: "Lee", email: "sam@example.com" };
  const answers = { ...EMPTY_APPLY_ANSWERS, phone: "555-010-0000", linkedin: "linkedin.com/in/sam", needsSponsorship: true, authorizedToWork: true, eeo: { ...EMPTY_APPLY_ANSWERS.eeo, gender: "Female" } };
  const f = (id: string, label: string, kind: string, options: string[] = [], required = true) => ({ id, label, kind: kind as never, options, required });

  it("maps labels to saved answers", () => {
    expect(fieldKey("First Name*")).toBe("firstName");
    expect(fieldKey("Will you now or in the future require employment visa sponsorship?")).toBe("sponsorship");
    expect(fieldKey("Are you legally authorized to work in the United States?")).toBe("authorized");
    expect(fieldKey("LinkedIn Profile")).toBe("linkedin");
    expect(fieldKey("Why Anthropic?")).toBeNull();
  });
  it("picks matching options, including yes/no and decline", () => {
    expect(pickOption("Yes", ["Yes", "No"])).toBe("Yes");
    expect(pickOption("Decline to self-identify", ["Male", "Female", "I don't wish to answer"])).toBe("I don't wish to answer");
    expect(pickOption("Female", ["Male", "Female", "Decline to self-identify"])).toBe("Female");
  });
  it("plans a real-looking form and leaves essay questions for AI", () => {
    const { plan, unknown } = planForm(
      [
        f("1", "First Name*", "text"),
        f("2", "Email*", "email"),
        f("3", "Attach", "file"),
        f("4", "Do you require visa sponsorship?*", "combobox", ["Yes", "No"]),
        f("5", "Gender", "radio", ["Male", "Female", "Decline to self-identify"], false),
        f("6", "Veteran Status", "select", ["I am not a protected veteran", "I decline to self-identify for protected veteran status"], false),
        f("7", "Why Anthropic?*", "textarea"),
        f("8", "I agree to the privacy notice", "checkbox", ["Yes"]),
      ],
      answers,
      person,
    );
    const by = Object.fromEntries(plan.map((p) => [p.id, p]));
    expect(by["1"].value).toBe("Sam");
    expect(by["2"].value).toBe("sam@example.com");
    expect(by["3"].resume).toBe(true);
    expect(by["4"].value).toBe("Yes");
    expect(by["5"].value).toBe("Female");
    expect(by["6"].value).toBe("I decline to self-identify for protected veteran status");
    expect(by["8"].values).toEqual(["Yes"]);
    expect(unknown.map((u) => u.id)).toEqual(["7"]);
  });
  it("builds the official form URL for supported job systems only", () => {
    expect(applicationForm({ feed: "greenhouse:anthropic", externalId: "123", applyUrl: "" })?.url).toBe("https://job-boards.greenhouse.io/embed/job_app?for=anthropic&token=123");
    expect(applicationForm({ feed: "lever:palantir", externalId: "abc", applyUrl: "" })?.url).toBe("https://jobs.lever.co/palantir/abc/apply");
    expect(applicationForm({ feed: "workday:x/y", externalId: "1", applyUrl: "" })).toBeNull();
  });
});

describe("auto-apply: agreements, EEO by options, yes/no wording", () => {
  const person = { firstName: "Sam", lastName: "Lee", email: "sam@example.com" };
  const f = (id: string, label: string, kind: string, options: string[] = [], required = true) => ({ id, label, kind: kind as never, options, required });

  it("accepts a single-option agreement dropdown", () => {
    const { plan, unknown } = planForm(
      [f("a", "Agreement to Arbitrate", "combobox", ["I understand and agree to the terms of the Agreement to Arbitrate set forth above."])],
      EMPTY_APPLY_ANSWERS,
      person,
    );
    expect(unknown).toHaveLength(0);
    expect(plan[0].value).toMatch(/^I understand and agree/);
  });

  it("never auto-accepts a yes/no question, even if it mentions a policy", () => {
    const { plan, unknown } = planForm([f("p", "AI Policy for Application", "combobox", ["Yes", "No"])], EMPTY_APPLY_ANSWERS, person);
    expect(plan).toHaveLength(0);
    expect(unknown.map((u) => u.id)).toEqual(["p"]);
  });

  it("recognises a mislabeled race group by its options and declines when unsaved", () => {
    const opts = ["American Indian or Alaska Native", "Asian", "Black or African American", "White", "Two or More Races", "Decline to self-identify"];
    const { plan } = planForm([f("r", "Two or More Races (Not Hispanic or Latino)", "radio", opts, false)], EMPTY_APPLY_ANSWERS, person);
    expect(plan[0].value).toBe("Decline to self-identify");
  });

  it("matches yes/no answers worded differently from the options", () => {
    expect(pickOption("No, I do not have a disability", ["Yes, I have a disability", "No, I don't have a disability", "I don't wish to answer"])).toBe("No, I don't have a disability");
    expect(fieldKey("Country")).toBe("country");
  });
});
