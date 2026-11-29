import { describe, expect, it } from "vitest";
import { jobSkills, passesMinMatch, quickFit, yearsRequired } from "./fit";
import { resolveCompanyByName, slugCandidates, splitUrlsAndNames } from "./ats/resolve";
import { buildNewJobsEmail, type JobDoc } from "./radar";
import type { VaultRecord } from "./honesty";

const rec = (id: string, over: Partial<VaultRecord> = {}): VaultRecord => ({
  id,
  kind: "project",
  title: "Telemetry dashboard",
  org: "",
  location: "",
  start: "2025",
  end: "2025",
  stack: ["React", "TypeScript"],
  responsibilities: ["Built charts for fleet telemetry"],
  outcomes: [],
  links: [],
  summary: "",
  updatedAt: 0,
  ...over,
});

const JD = {
  title: "Software Engineer, New Grad",
  description: "You will build React and TypeScript apps backed by PostgreSQL and Kafka. Experience with Docker is a plus. Go to market with our team.",
};

describe("jobSkills", () => {
  it("finds technologies and skips ambiguous English words", () => {
    const s = jobSkills(JD.title, JD.description).map((x) => x.toLowerCase());
    expect(s).toEqual(expect.arrayContaining(["react", "typescript", "postgresql", "kafka", "docker"]));
    expect(s).not.toContain("go");
  });
});

describe("quickFit", () => {
  it("picks evidencing records, separates missing from unproven", () => {
    const records = [
      rec("p1"),
      rec("p2", { title: "Orders API", stack: ["Postgres", "Docker"] }),
      rec("e1", { kind: "education", title: "BS CS", stack: [] }),
    ];
    const f = quickFit(JD, records, ["Kafka"]);
    expect(f.topRecords.map((r) => r.id)).toEqual(["p1", "p2"]);
    expect(f.covered.map((s) => s.toLowerCase())).toEqual(expect.arrayContaining(["react", "typescript", "postgresql", "docker"]));
    expect(f.missing).toEqual([]);
    expect(f.unproven.map((s) => s.toLowerCase())).toEqual(["kafka"]);
    expect(f.matchPct).toBe(78); // Docker is "a plus": preferred, counts once; required skills count twice
  });

  it("reports gaps when the vault is empty", () => {
    const f = quickFit(JD, []);
    expect(f.topRecords).toEqual([]);
    expect(f.missing.length).toBe(5);
    expect(f.matchPct).toBe(0);
  });

  it("has no match score when the posting names no technologies", () => {
    expect(quickFit({ title: "Recruiter", description: "Talk to people." }, [rec("p1")]).matchPct).toBeNull();
  });
});

describe("company name resolution", () => {
  it("builds board-name guesses", () => {
    expect(slugCandidates("Scale AI, Inc.")).toEqual(["scaleai", "scale-ai", "scaleaiinc", "scale"]);
    expect(slugCandidates("Stripe")).toEqual(["stripe"]);
  });

  it("prefers the most literal slug, then Greenhouse > Ashby > Lever", async () => {
    const live = new Set(["lever:scaleai", "ashby:scaleai", "greenhouse:scale"]);
    const r = await resolveCompanyByName("Scale AI", async (q) => live.has(`${q.kind}:${q.slug}`));
    expect(r).toEqual({ ref: { kind: "ashby", token: "scaleai" }, careersUrl: "https://jobs.ashbyhq.com/scaleai" });
  });

  it("returns null when nothing matches, and survives probe errors", async () => {
    expect(await resolveCompanyByName("Nope Co", async () => { throw new Error("network"); })).toBeNull();
  });

  it("splits pasted text into URLs and names", () => {
    expect(splitUrlsAndNames("Stripe\nhttps://jobs.lever.co/palantir\nFigma, Notion\nScale AI, Inc.\nopenai.com/careers")).toEqual({
      urls: ["https://jobs.lever.co/palantir", "openai.com/careers"],
      names: ["Stripe", "Figma", "Notion", "Scale AI"],
    });
  });
});

describe("alert email with fit", () => {
  it("lists projects to use and missing skills, escaped", () => {
    const job = { title: "SWE", company: "Acme", location: "", applyUrl: "https://x.co/apply", url: "https://x.co", postedAt: null, postedAtPrecision: "unknown" } as unknown as JobDoc;
    const fit = quickFit(JD, [rec("p1", { title: "<Dash>" })]);
    const mail = buildNewJobsEmail("a@b.co", [{ id: "j1", job }], 0, "https://app", { j1: fit });
    expect(mail.message.text).toContain("Your strong areas: ");
    expect(mail.message.text).toContain("(<Dash>)");
    expect(mail.message.text).toContain("Where you're lacking: ");
    expect(mail.message.text).toContain("Put these on your resume: <Dash>");
    expect(mail.message.html).toContain("&lt;Dash&gt;");
    expect(mail.message.html).not.toContain("<Dash>");
  });
});

describe("abandoned boards", () => {
  it("skips a nearly empty Greenhouse board when another ATS has the company", async () => {
    const live = new Set(["greenhouse:ramp", "ashby:ramp"]);
    const probe = async (q: { kind: string; slug: string }) => live.has(`${q.kind}:${q.slug}`);
    expect((await resolveCompanyByName("Ramp", probe, async () => 1))?.ref.kind).toBe("ashby");
    expect((await resolveCompanyByName("Ramp", probe, async () => 40))?.ref.kind).toBe("greenhouse");
  });
});

describe("description scan", () => {
  it("finds the user's own niche skills in the posting", () => {
    const f = quickFit({ title: "Product Designer", description: "Daily work in Figma and Tableau dashboards." }, [rec("p1", { stack: ["Figma"] })], ["Figma", "Tableau"]);
    expect(f.covered).toEqual(["Figma"]);
    expect(f.unproven).toEqual(["Tableau"]);
    expect(f.strengths).toEqual([{ skill: "Figma", proof: ["Telemetry dashboard"] }]);
  });

  it("reads required years of experience", () => {
    expect(yearsRequired("You have 3+ years of professional experience with Python.")).toBe(3);
    expect(yearsRequired("2-4 years of experience, or at least 5 years experience in a related field")).toBe(2);
    expect(yearsRequired("New grads welcome. We were founded 10 years ago.")).toBeNull();
  });

  it("applies the minimum match setting", () => {
    const f = quickFit(JD, [rec("p1")]);
    expect(passesMinMatch(f, 0)).toBe(true);
    expect(passesMinMatch(f, 70)).toBe(false);
    expect(passesMinMatch(quickFit({ title: "Recruiter", description: "" }, []), 70)).toBe(true);
  });
});
