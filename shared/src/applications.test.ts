import { describe, expect, it } from "vitest";
import { countByStatus, createApplication, isStale, transition } from "./applications";

const T0 = Date.UTC(2026, 10, 1);
const DAY = 86_400_000;

describe("createApplication", () => {
  it("defaults to Found with no applied time", () => {
    const a = createApplication({ company: " Waymo ", title: "SWE" }, T0);
    expect(a.status).toBe("found");
    expect(a.company).toBe("Waymo");
    expect(a.appliedAt).toBeNull();
    expect(a.history).toEqual([{ status: "found", at: T0, by: "user" }]);
  });

  it("supports backdating an application made before using the app", () => {
    const a = createApplication({ company: "Acme", title: "SWE", status: "applied", appliedAt: T0 - 3 * DAY }, T0);
    expect(a.appliedAt).toBe(T0 - 3 * DAY);
    expect(a.history[0].at).toBe(T0 - 3 * DAY);
  });
});

describe("transition", () => {
  const base = createApplication({ company: "Acme", title: "SWE" }, T0);

  it("records applied time and history", () => {
    const a = transition(base, "applied", "apply", T0 + 1000);
    expect(a.appliedAt).toBe(T0 + 1000);
    expect(a.firstResponseAt).toBeNull();
    expect(a.history.map((h) => h.status)).toEqual(["found", "applied"]);
  });

  it("sets first response once, on the first reply", () => {
    const a = transition(transition(base, "applied", "user", T0), "assessment", "gmail", T0 + 2 * DAY);
    const b = transition(a, "interview", "gmail", T0 + 5 * DAY);
    expect(a.firstResponseAt).toBe(T0 + 2 * DAY);
    expect(b.firstResponseAt).toBe(T0 + 2 * DAY);
  });

  it("jumping straight from Found to Interview sets appliedAt", () => {
    const a = transition(base, "interview", "user", T0 + 10);
    expect(a.appliedAt).toBe(T0 + 10);
  });

  it("Gmail never moves a card backwards or reopens it", () => {
    const interview = transition(transition(base, "applied", "user", T0), "interview", "user", T0 + DAY);
    expect(transition(interview, "applied", "gmail", T0 + 2 * DAY)).toBe(interview);
    const rejected = transition(interview, "rejected", "gmail", T0 + 3 * DAY);
    expect(transition(rejected, "offer", "gmail", T0 + 4 * DAY)).toBe(rejected);
  });

  it("the user can always correct a status", () => {
    const rejected = transition(transition(base, "applied", "user", T0), "rejected", "gmail", T0 + DAY);
    expect(transition(rejected, "interview", "user", T0 + 2 * DAY).status).toBe("interview");
  });

  it("is a no-op for the same status", () => {
    expect(transition(base, "found", "user", T0 + 1)).toBe(base);
  });
});

describe("isStale / countByStatus", () => {
  it("flags applied cards with no reply after 14 days", () => {
    const a = transition(createApplication({ company: "A", title: "T" }, T0), "applied", "user", T0);
    expect(isStale(a, T0 + 14 * DAY)).toBe(false);
    expect(isStale(a, T0 + 15 * DAY)).toBe(true);
    expect(isStale(transition(a, "interview", "user", T0 + DAY), T0 + 30 * DAY)).toBe(false);
  });

  it("counts statuses", () => {
    const apps = [
      createApplication({ company: "A", title: "T" }, T0),
      createApplication({ company: "B", title: "T", status: "applied" }, T0),
      createApplication({ company: "C", title: "T", status: "applied" }, T0),
    ];
    expect(countByStatus(apps)).toMatchObject({ found: 1, applied: 2, offer: 0 });
  });
});
