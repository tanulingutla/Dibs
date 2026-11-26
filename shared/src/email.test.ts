import { describe, expect, it } from "vitest";
import { classifyByRules, decodeBase64Url, gmailQuery, matchEmailToApplication, type EmailLite } from "./email";
import { createApplication } from "./applications";

const T = Date.UTC(2026, 10, 1);
const mail = (subject: string, body: string, from = "Recruiting <no-reply@greenhouse.io>"): EmailLite => ({ id: "m", from, subject, body, date: T + 86_400_000 });

describe("classifyByRules", () => {
  it.each([
    ["Thank you for applying to Waymo", "We have received your application for Software Engineer.", "applied"],
    ["Your application to Stripe", "Thanks for applying. Unfortunately, we have decided to move forward with other candidates.", "rejection"],
    ["Next steps", "We'd like to invite you to complete a coding challenge on HackerRank within 7 days.", "assessment"],
    ["Interview invitation", "Please share your availability for an interview next week, or book a time via Calendly.", "interview"],
    ["Offer", "We are delighted to extend an offer for the role of Software Engineer.", "offer"],
    ["Weekly newsletter", "Top 10 tips for your job search", "other"],
  ])("%s -> %s", (subject, body, label) => {
    expect(classifyByRules({ subject, body }).label).toBe(label);
  });
});

describe("matchEmailToApplication", () => {
  const waymo = { ...createApplication({ company: "Waymo", title: "Software Engineer", status: "applied" }, T), id: "w" };
  const stripe = { ...createApplication({ company: "Stripe", title: "Backend Engineer", status: "applied" }, T), id: "s" };

  it("matches by company in subject", () => {
    expect(matchEmailToApplication(mail("Your application to Waymo", "Hi"), [waymo, stripe])?.id).toBe("w");
  });
  it("matches by sender domain", () => {
    expect(matchEmailToApplication(mail("Update", "Hi there", "Jane <jane@stripe.com>"), [waymo, stripe])?.id).toBe("s");
  });
  it("does not guess when nothing matches", () => {
    expect(matchEmailToApplication(mail("Hello", "Generic"), [waymo, stripe])).toBeNull();
  });
  it("returns null when ambiguous", () => {
    expect(matchEmailToApplication(mail("Waymo and Stripe", "both"), [waymo, stripe])).toBeNull();
  });
});

describe("helpers", () => {
  it("builds a Gmail query", () => {
    const q = gmailQuery(30, ["Waymo", "X"]);
    expect(q).toMatch(/^newer_than:30d/);
    expect(q).toContain("from:greenhouse.io");
    expect(q).toContain('"Waymo"');
    expect(q).not.toContain('"X"');
  });
  it("decodes base64url UTF-8", () => {
    const enc = Buffer.from("Héllo — offer ✓").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(decodeBase64Url(enc)).toBe("Héllo — offer ✓");
  });
});
