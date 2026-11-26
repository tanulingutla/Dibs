import { describe, expect, it } from "vitest";
import {
  evidencedSkills,
  gapSkills,
  isGrounded,
  rankRecords,
  selectForOnePage,
  skillsLine,
  sourceLines,
  verifyBullet,
  type VaultRecord,
} from "./honesty";

const rec = (id: string, over: Partial<VaultRecord> = {}): VaultRecord => ({
  id,
  kind: "experience",
  title: "Software Engineer Intern",
  org: "Acme Robotics",
  location: "Remote",
  start: "2025-06",
  end: "2025-08",
  stack: ["TypeScript", "Postgres", "Docker"],
  responsibilities: ["Built a REST API in Node for fleet telemetry", "Wrote integration tests with Jest"],
  outcomes: ["Cut p95 latency from 800ms to 220ms", "Onboarded 3 new teams"],
  links: [],
  summary: "",
  updatedAt: 0,
  ...over,
});

describe("evidence", () => {
  const r = rec("a");
  it("matches skills via stack, aliases and text", () => {
    expect(evidencedSkills(r, ["PostgreSQL", "Node.js", "Jest", "Kubernetes", "REST APIs"])).toEqual(["PostgreSQL", "Node.js", "Jest", "REST APIs"]);
  });
  it("gap skills are JD skills no record evidences", () => {
    expect(gapSkills(["TypeScript", "Kubernetes", "k8s", "Go"], [r])).toEqual(["Kubernetes", "Go"]);
  });
  it("source lines are numbered evidence", () => {
    expect(sourceLines(r)).toHaveLength(4);
  });
});

describe("verifyBullet", () => {
  const r = rec("a");
  const other = rec("b", { org: "Globex Corporation", stack: ["Kubernetes"] });
  const check = (text: string) => verifyBullet({ text, source_record_id: "a", source_line: 2 }, r, [r, other]);

  it("passes a faithful rewrite", () => {
    expect(check("Reduced p95 API latency from 800ms to 220ms for fleet telemetry using TypeScript and PostgreSQL")).toEqual([]);
  });
  it("flags invented metrics", () => {
    expect(check("Cut latency by 70% across 12 services")).toEqual(['Number "70%" is not in the source', 'Number "12" is not in the source']);
  });
  it("flags technologies the record doesn't mention", () => {
    expect(check("Deployed the API on Kubernetes")).toContain('"kubernetes" is not in this record');
  });
  it("flags employers from other records and unknown dates", () => {
    const issues = check("Partnered with Globex Corporation in 2023");
    expect(issues).toContain('Mentions "Globex Corporation" from a different record');
    expect(issues).toContain('Date "2023" is not in the source');
  });
  it("rejects a wrong source id", () => {
    expect(verifyBullet({ text: "x", source_record_id: "zzz", source_line: 0 }, r, [r])).toEqual(["Unknown source record"]);
  });
  it("checks JD skills too", () => {
    expect(verifyBullet({ text: "Used Snowpark for ETL", source_record_id: "a", source_line: 0 }, r, [r], ["Snowpark"])).toContain(
      '"Snowpark" is not in this record',
    );
  });
});

describe("ranking + one page", () => {
  const a = rec("a");
  const b = rec("b", { stack: ["Excel"], responsibilities: ["Organized events"], outcomes: [], title: "Event Lead", end: "2024-05" });
  const p = rec("p", { kind: "project", title: "Telemetry dashboard", org: "", stack: ["React", "Postgres"] });
  const edu = rec("e", { kind: "education", title: "BS Computer Science", org: "State University", stack: [] });

  it("ranks by evidence + relevance, not relevance alone", () => {
    const ranked = rankRecords(
      [a, b, p, edu],
      [
        { recordId: "a", relevance: 6, reason: "" },
        { recordId: "b", relevance: 10, reason: "model overrated this" },
        { recordId: "p", relevance: 7, reason: "" },
      ],
      ["TypeScript", "PostgreSQL", "Docker"],
      ["React"],
    );
    expect(ranked[0].record.id).toBe("a");
    expect(ranked.find((x) => x.record.id === "b")!.matchedRequired).toEqual([]);
    const page = selectForOnePage(ranked);
    expect(page.projects.map((x) => x.record.id)).toEqual(["p"]);
    expect(page.education.map((x) => x.id)).toEqual(["e"]);
    expect(page.experiences[0].record.id).toBe("a"); // newest first among chosen
  });

  it("skills line contains only evidenced skills, JD-required first", () => {
    expect(skillsLine([a, p], ["PostgreSQL", "Kubernetes"], ["React"]).slice(0, 2)).toEqual(["PostgreSQL", "React"]);
    expect(skillsLine([a, p], ["Kubernetes"], [])).not.toContain("Kubernetes");
  });
});

describe("isGrounded", () => {
  const src = "Interned at Acme. Built a telemetry API in Node and cut latency from 800ms to 220ms.";
  it("keeps lines made of the user's words", () => {
    expect(isGrounded("Built a telemetry API in Node", src)).toBe(true);
  });
  it("drops invented lines", () => {
    expect(isGrounded("Led a team of twelve engineers on Kubernetes migration", src)).toBe(false);
  });
});
