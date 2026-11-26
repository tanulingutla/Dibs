import { describe, expect, it } from "vitest";
import { buildNewJobsEmail, planPoll } from "./radar";
import type { NormalizedJob } from "./ats/types";

const NOW = Date.parse("2026-11-26T12:00:00Z");
const job = (id: string, title: string, extra: Partial<NormalizedJob> = {}): NormalizedJob => ({
  externalId: id,
  title,
  location: "Remote, US",
  department: "",
  remote: true,
  url: `https://jobs.lever.co/acme/${id}`,
  applyUrl: `https://jobs.lever.co/acme/${id}/apply`,
  postedAt: NOW - 7 * 60_000,
  postedAtPrecision: "exact",
  description: "",
  ...extra,
});
const company = { name: "Acme", careersUrl: "https://jobs.lever.co/acme", ats: { kind: "lever" as const, token: "acme" } };
const filters = { titleKeywords: ["engineer"], excludeKeywords: ["manager"], locations: ["remote"] };

describe("planPoll", () => {
  const jobs = [job("1", "Software Engineer"), job("2", "Engineering Manager"), job("3", "Designer")];

  it("first poll is a baseline: stores open matches as not-new, notifies nothing", () => {
    const p = planPoll("c1", { ...company, seenIds: null }, jobs, filters, NOW);
    expect(p.newMatches).toEqual([]);
    expect(p.upserts.map((u) => [u.job.externalId, u.job.isNew])).toEqual([["1", false]]);
    expect(p.seenIds).toEqual(["1", "2", "3"]);
    expect(p.jobCount).toBe(3);
  });

  it("later polls report only unseen matching jobs as new", () => {
    const next = [...jobs, job("4", "Backend Engineer"), job("5", "Recruiter")];
    const p = planPoll("c1", { ...company, seenIds: ["1", "2", "3"] }, next, filters, NOW);
    expect(p.newMatches.map((m) => m.job.externalId)).toEqual(["4"]);
    expect(p.upserts).toHaveLength(1);
    expect(p.newMatches[0].job).toMatchObject({ isNew: true, company: "Acme", feed: "lever:acme", notifiedAt: null });
    expect(p.newMatches[0].id).toBe("lever:acme:4");
  });

  it("keeps previously seen ids when a feed comes back partial, so they never re-alert", () => {
    const partial = planPoll("c1", { ...company, seenIds: ["1", "2", "3"] }, [jobs[0]], filters, NOW);
    expect(partial.seenIds).toEqual(["1", "2", "3"]);
    const later = planPoll("c1", { ...company, seenIds: partial.seenIds }, jobs, filters, NOW);
    expect(later.newMatches).toEqual([]);
  });

  it("rematch re-stores currently open matches after a filter change", () => {
    const p = planPoll("c1", { ...company, seenIds: ["1", "2", "3"] }, jobs, { ...filters, titleKeywords: ["designer"] }, NOW, {
      rematch: true,
    });
    expect(p.newMatches).toEqual([]);
    expect(p.upserts.map((u) => u.job.externalId)).toEqual(["3"]);
  });
});

describe("buildNewJobsEmail", () => {
  it("includes company, role, minutes since posted, official apply link and deep link", () => {
    const p = planPoll("c1", { ...company, seenIds: [] }, [job("9", "Platform Engineer")], filters, NOW);
    const mail = buildNewJobsEmail("me@example.com", p.newMatches, NOW, "https://earlybird.web.app/");
    expect(mail.to).toBe("me@example.com");
    expect(mail.message.subject).toBe("New: Platform Engineer at Acme (posted 7 min ago)");
    expect(mail.message.text).toContain("Posted 7 minutes ago");
    expect(mail.message.text).toContain("Apply (official): https://jobs.lever.co/acme/9/apply");
    expect(mail.message.text).toContain("https://earlybird.web.app/open?job=lever%3Aacme%3A9");
    expect(mail.message.html).toContain("Apply on official site");
  });

  it("escapes HTML in job titles", () => {
    const p = planPoll("c1", { ...company, seenIds: [] }, [job("x", "Engineer <script>")], filters, NOW);
    expect(buildNewJobsEmail("a@b.c", p.newMatches, NOW, "https://x").message.html).not.toContain("<script>");
  });
});
