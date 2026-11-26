import { describe, expect, it } from "vitest";
import { computeMetrics, median, reached } from "./metrics";
import { createApplication, transition, type Application } from "./applications";

const NOW = Date.UTC(2026, 10, 26, 12);
const DAY = 86_400_000;
let n = 0;
function app(company: string, steps: [Parameters<typeof transition>[1], number][], postedAt: number | null = null): Application {
  let a: Application = { ...createApplication({ company, title: "SWE", postedAt }, NOW - 60 * DAY), id: String(n++) };
  for (const [s, at] of steps) a = transition(a, s, "user", at);
  return a;
}

describe("metrics", () => {
  const posted = NOW - 30 * DAY;
  const apps = [
    app("Waymo", [["applied", posted + 12 * 60_000], ["interview", posted + 5 * DAY]], posted), // applied 12 min after posting
    app("Waymo", [["applied", NOW - 20 * DAY]]), // stale
    app("Stripe", [["applied", NOW - 10 * DAY], ["assessment", NOW - 8 * DAY], ["rejected", NOW - 5 * DAY]]),
    app("Acme", [["applied", posted + 3 * 60 * 60_000], ["offer", posted + 9 * DAY]], posted), // 3h after posting
    app("Found Only", []),
  ];
  const m = computeMetrics(apps, NOW);

  it("funnel counts every stage reached, with offer implying interview", () => {
    expect(m.funnel).toEqual([
      { stage: "applied", count: 4 },
      { stage: "assessment", count: 1 },
      { stage: "interview", count: 2 },
      { stage: "offer", count: 1 },
    ]);
    expect(m.rejected).toBe(1);
  });

  it("response rate and median time to response", () => {
    expect(m.applied).toBe(4);
    expect(m.responded).toBe(3);
    expect(m.responseRate).toBeCloseTo(0.75);
    // waymo 5d - 12min, stripe 2d, acme 9d - 3h
    expect(m.medianDaysToResponse).toBeCloseTo(5 - 12 / 1440, 3);
  });

  it("speed: minutes from posting to applying", () => {
    expect(m.speed).toEqual({ sample: 2, medianMinutes: (12 + 180) / 2, within60: 1, within24h: 2 });
  });

  it("per company + stale", () => {
    expect(m.perCompany[0]).toMatchObject({ company: "Waymo", applied: 2, responses: 1, interviews: 1 });
    expect(m.stale.map((a) => a.company)).toEqual(["Waymo"]);
  });

  it("weekly buckets", () => {
    expect(m.weekly).toHaveLength(8);
    expect(m.weekly.reduce((s, w) => s + w.applied, 0)).toBe(4); // all four were applied within the last 8 weeks (spans a DST change)
  });

  it("helpers", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([])).toBeNull();
    expect(reached(apps[3], "interview")).toBe(true);
    expect(reached(apps[2], "interview")).toBe(false);
  });
});
