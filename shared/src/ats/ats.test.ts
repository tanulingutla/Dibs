import { describe, expect, it } from "vitest";
import gh from "./fixtures/greenhouse-waymo.json";
import lv from "./fixtures/lever-palantir.json";
import ab from "./fixtures/ashby-openai.json";
import wd from "./fixtures/workday-nvidia.json";
import { ashby, fetchFeed, greenhouse, hasFeed, lever, parseWorkdayPostedOn, workday } from "./adapters";
import { detectFromHtml, detectFromUrl, feedKey, parseUrlList } from "./detect";
import { containsTerm, formatAgo, jobDocId, matchesFilters, newJobs } from "./match";
import { htmlToText } from "./text";

const NOW = Date.parse("2026-11-26T12:00:00Z");
const DAY = 86_400_000;

describe("Greenhouse adapter (saved Waymo feed)", () => {
  const { jobs } = greenhouse.parse(gh, { kind: "greenhouse", token: "waymo" }, NOW, 0);
  it("normalizes every job", () => {
    expect(jobs).toHaveLength(3);
    const j = jobs[0];
    expect(j.externalId).toBe("8257205");
    expect(j.title).toMatch(/Software Engineer/);
    expect(j.location).toBe("Mountain View, CA, USA");
    expect(j.url).toBe("https://careers.withwaymo.com/jobs?gh_jid=8257205");
    expect(j.postedAt).toBe(Date.parse("2026-10-05T15:44:22-04:00")); // first_published, not updated_at
    expect(j.postedAtPrecision).toBe("exact");
  });
  it("decodes the entity-escaped HTML content into plain text", () => {
    expect(jobs[0].description).toMatch(/^Waymo is an autonomous driving technology company/);
    expect(jobs[0].description).not.toMatch(/&lt;|<div/);
  });
  it("builds the official API request", () => {
    expect(greenhouse.request({ kind: "greenhouse", token: "waymo" }, 0).url).toBe(
      "https://boards-api.greenhouse.io/v1/boards/waymo/jobs?content=true",
    );
  });
});

describe("Lever adapter (saved Palantir feed)", () => {
  const { jobs } = lever.parse(lv, { kind: "lever", token: "palantir" }, NOW, 0);
  it("normalizes ids, urls, dates", () => {
    expect(jobs).toHaveLength(3);
    expect(jobs[0].externalId).toBe("6ed76ce8-4156-4b60-b120-403538bd66cd");
    expect(jobs[0].url).toBe("https://jobs.lever.co/palantir/6ed76ce8-4156-4b60-b120-403538bd66cd");
    expect(jobs[0].applyUrl).toMatch(/\/apply$/);
    expect(jobs[0].postedAt).toBe(1786469891368);
    expect(jobs[0].location).toBe("Singapore, Singapore");
    expect(jobs[0].description.length).toBeGreaterThan(100);
  });
  it("tolerates a non-array response", () => {
    expect(lever.parse({ ok: false }, { kind: "lever", token: "x" }, NOW, 0).jobs).toEqual([]);
  });
});

describe("Ashby adapter (saved OpenAI feed)", () => {
  const { jobs } = ashby.parse(ab, { kind: "ashby", token: "openai" }, NOW, 0);
  it("normalizes and keeps remote flag + apply url", () => {
    expect(jobs.length).toBeGreaterThan(0);
    const j = jobs[0];
    expect(j.title).toBe("Technical Program Manager, Compute Infrastructure");
    expect(j.remote).toBe(true);
    expect(j.applyUrl).toMatch(/\/application$/);
    expect(j.postedAt).toBe(Date.parse("2026-11-05T02:20:02.702+00:00"));
  });
  it("skips unlisted postings", () => {
    const hidden = { jobs: [{ ...ab.jobs[0], isListed: false }] };
    expect(ashby.parse(hidden, { kind: "ashby", token: "openai" }, NOW, 0).jobs).toEqual([]);
  });
});

describe("Workday adapter (saved NVIDIA feed)", () => {
  const ref = { kind: "workday" as const, token: "nvidia", host: "nvidia.wd5.myworkdayjobs.com", site: "NVIDIAExternalCareerSite" };
  it("builds the cxs POST request with paging", () => {
    const r = workday.request(ref, 1);
    expect(r.method).toBe("POST");
    expect(r.url).toBe("https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs");
    expect(JSON.parse(r.body!)).toMatchObject({ limit: 20, offset: 20 });
  });
  it("normalizes postings with day precision", () => {
    const { jobs, nextPage } = workday.parse(wd, ref, NOW, 0);
    expect(jobs[0]).toMatchObject({
      externalId: "JR2030662",
      title: "Power Architecture Engineer",
      url: "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/India-Bengaluru/Power-Architecture-Engineer_JR2030662",
      postedAt: NOW,
      postedAtPrecision: "day",
    });
    expect(nextPage).toBe(1); // total is large, so more pages exist
  });
  it("parses relative posted dates", () => {
    expect(parseWorkdayPostedOn("Posted Today", NOW)).toBe(NOW);
    expect(parseWorkdayPostedOn("Posted Yesterday", NOW)).toBe(NOW - DAY);
    expect(parseWorkdayPostedOn("Posted 3 Days Ago", NOW)).toBe(NOW - 3 * DAY);
    expect(parseWorkdayPostedOn("Posted 30+ Days Ago", NOW)).toBe(NOW - 30 * DAY);
    expect(parseWorkdayPostedOn(undefined, NOW)).toBeNull();
  });
  it("fetchFeed stops at the page cap and dedupes", async () => {
    let calls = 0;
    const jobs = await fetchFeed(ref, async () => (calls++, wd), NOW, { pageDelayMs: 0 });
    expect(calls).toBe(3);
    expect(jobs).toHaveLength(3); // same fixture each page -> deduped
  });
  it("fetchFeed keeps earlier pages when a later page is rate-limited", async () => {
    let calls = 0;
    const jobs = await fetchFeed(ref, async () => {
      if (calls++ > 0) throw new Error("HTTP 429");
      return wd;
    }, NOW, { pageDelayMs: 0 });
    expect(jobs).toHaveLength(3);
  });
  it("fetchFeed throws if the first page fails", async () => {
    await expect(fetchFeed(ref, async () => { throw new Error("HTTP 404"); }, NOW, { pageDelayMs: 0 })).rejects.toThrow("404");
  });
});

describe("detectFromUrl", () => {
  it.each([
    ["https://boards.greenhouse.io/waymo", "greenhouse:waymo"],
    ["https://job-boards.greenhouse.io/anthropic/jobs/123", "greenhouse:anthropic"],
    ["https://boards.greenhouse.io/embed/job_board?for=stripe&b=x", "greenhouse:stripe"],
    ["https://boards-api.greenhouse.io/v1/boards/figma/jobs", "greenhouse:figma"],
    ["https://jobs.lever.co/palantir/abc", "lever:palantir"],
    ["https://jobs.ashbyhq.com/openai", "ashby:openai"],
    ["https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/x", "workday:nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite"],
    ["https://adobe.wd5.myworkdayjobs.com/external_experienced", "workday:adobe.wd5.myworkdayjobs.com/external_experienced"],
  ])("%s", (url, key) => {
    const ref = detectFromUrl(url);
    expect(ref && feedKey(ref)).toBe(key);
  });
  it("returns null for unknown sites", () => {
    expect(detectFromUrl("https://careers.example.com/jobs")).toBeNull();
  });
});

describe("detectFromHtml", () => {
  it("finds an embedded Greenhouse board", () => {
    const html = `<script src="https://boards.greenhouse.io/embed/job_board/js?for=waymo"></script>`;
    expect(detectFromHtml(html)).toEqual({ kind: "greenhouse", token: "waymo" });
  });
  it("picks the most-linked ATS", () => {
    const html = `<a href="https://jobs.lever.co/acme/1">a</a><a href="https://jobs.lever.co/acme/2">b</a><a href="https://boards.greenhouse.io/other">c</a>`;
    expect(detectFromHtml(html)).toEqual({ kind: "lever", token: "acme" });
  });
  it("returns null when there is no ATS", () => {
    expect(detectFromHtml("<p>We are hiring! Email us.</p>")).toBeNull();
  });
});

describe("matching", () => {
  const job = { title: "Senior Software Engineer, Backend", location: "New York, NY", remote: false };
  it("title keywords are whole-word", () => {
    expect(containsTerm("Internal Tools Engineer", "intern")).toBe(false);
    expect(containsTerm("Software Engineer Intern", "intern")).toBe(true);
    expect(containsTerm("C++ Developer", "c++")).toBe(true);
  });
  it("applies include, exclude, location", () => {
    expect(matchesFilters(job, { titleKeywords: ["engineer"], excludeKeywords: [], locations: [] })).toBe(true);
    expect(matchesFilters(job, { titleKeywords: ["engineer"], excludeKeywords: ["senior"], locations: [] })).toBe(false);
    expect(matchesFilters(job, { titleKeywords: [], excludeKeywords: [], locations: ["new york"] })).toBe(true);
    expect(matchesFilters(job, { titleKeywords: [], excludeKeywords: [], locations: ["remote"] })).toBe(false);
    expect(matchesFilters({ ...job, remote: true }, { titleKeywords: [], excludeKeywords: [], locations: ["remote"] })).toBe(true);
  });
  it("first poll is a baseline", () => {
    const jobs = [{ externalId: "1" }, { externalId: "2" }];
    expect(newJobs(jobs, null)).toEqual([]);
    expect(newJobs(jobs, ["1"])).toEqual([{ externalId: "2" }]);
  });
  it("job doc ids are Firestore-safe", () => {
    expect(jobDocId("workday:x/y", "/job/a b")).not.toMatch(/\//);
  });
  it("formats posting age", () => {
    expect(formatAgo(NOW - 7 * 60_000, NOW)).toBe("posted 7 min ago");
    expect(formatAgo(NOW - 3 * DAY, NOW, "day")).toBe("posted 3d ago");
  });
});

describe("helpers", () => {
  it("parses pasted URL lists", () => {
    expect(parseUrlList("https://jobs.lever.co/a, boards.greenhouse.io/b\nhttps://jobs.ashbyhq.com/c).")).toEqual([
      "https://jobs.lever.co/a",
      "https://jobs.ashbyhq.com/c",
      "https://boards.greenhouse.io/b",
    ]);
  });
  it("hasFeed requires Workday host + site", () => {
    expect(hasFeed({ kind: "workday", token: "x" })).toBe(false);
    expect(hasFeed({ kind: "custom", token: "https://x" })).toBe(false);
    expect(hasFeed({ kind: "lever", token: "x" })).toBe(true);
  });
  it("htmlToText handles lists and entities", () => {
    expect(htmlToText("<ul><li>Go &amp; Rust</li><li>SQL</li></ul>")).toBe("• Go & Rust\n• SQL");
  });
});
