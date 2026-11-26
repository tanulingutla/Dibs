import { describe, expect, it } from "vitest";
import { companyFromUrl, guessFromTab } from "./guess";

describe("companyFromUrl", () => {
  it.each([
    ["https://boards.greenhouse.io/waymo/jobs/123", "Waymo"],
    ["https://job-boards.greenhouse.io/scale-ai/jobs/9", "Scale Ai"],
    ["https://jobs.lever.co/palantir/abc-def", "Palantir"],
    ["https://jobs.ashbyhq.com/openai/123", "Openai"],
    ["https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/x", "Nvidia"],
    ["https://careers.acme.com/jobs/1", "Acme"],
  ])("%s -> %s", (url, company) => {
    expect(companyFromUrl(url)).toBe(company);
  });
});

describe("guessFromTab", () => {
  it("parses Greenhouse 'Job Application for X at Y'", () => {
    expect(guessFromTab("https://boards.greenhouse.io/waymo/jobs/1", "Job Application for Software Engineer, Perception at Waymo")).toEqual({
      company: "Waymo",
      title: "Software Engineer, Perception",
    });
  });

  it("parses Lever 'Company - Title'", () => {
    expect(guessFromTab("https://jobs.lever.co/palantir/1", "Palantir - Forward Deployed Engineer")).toEqual({
      company: "Palantir",
      title: "Forward Deployed Engineer",
    });
  });

  it("uses the 'at Company' text on non-ATS sites", () => {
    expect(guessFromTab("https://careers.example.com/1", "Backend Engineer at Stripe | Careers")).toEqual({
      company: "Stripe",
      title: "Backend Engineer",
    });
  });
});
