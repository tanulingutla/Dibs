/**
 * DESIGN MODE ONLY: fills the in-memory store using the app's real data code (profile, demo Vault and
 * tracker, companies) plus saved real job-feed fixtures, so screenshots show realistic screens.
 */
import { ashby, greenhouse, lever, type NormalizedJob } from "@earlybird/shared";
import { getDocs, collection, doc, updateDoc, getFirestore } from "firebase/firestore";
import { loadDemoData } from "../data/demo";
import { saveProfile, filtersFor } from "../data/profile";
import { applyPlan, type Company } from "../data/radar";
import waymo from "../../../shared/src/ats/fixtures/greenhouse-waymo.json";
import palantir from "../../../shared/src/ats/fixtures/lever-palantir.json";
import openai from "../../../shared/src/ats/fixtures/ashby-openai.json";

const UID = "design-user";
const HOUR = 3_600_000;

/** Two postings written to exercise every part of the fit view (required vs nice, years, sponsorship). */
const EXTRA: NormalizedJob[] = [
  {
    externalId: "design-1",
    title: "Software Engineer, New Grad (Backend)",
    location: "Mountain View, CA",
    department: "Engineering",
    remote: false,
    url: "https://boards.greenhouse.io/waymo",
    applyUrl: "https://boards.greenhouse.io/waymo",
    postedAt: Date.now() - 0.4 * HOUR,
    postedAtPrecision: "exact",
    description: `About the role
You will build backend services and APIs that move sensor data through our fleet.

Requirements
- BS in Computer Science or related field
- Experience with Python or Java and SQL (PostgreSQL)
- Familiarity with Docker

Nice to have
- Kubernetes
- Kafka

Salary: $150,000 - $180,000. Visa sponsorship is available for this role. Hybrid in Mountain View.`,
  },
  {
    externalId: "design-2",
    title: "Software Engineer II, Data Platform",
    location: "Remote, US",
    department: "Data",
    remote: true,
    url: "https://boards.greenhouse.io/waymo",
    applyUrl: "https://boards.greenhouse.io/waymo",
    postedAt: Date.now() - 2.5 * HOUR,
    postedAtPrecision: "exact",
    description: `Qualifications
- 3+ years of professional experience building data pipelines
- Strong Python, Airflow and Spark
- Snowflake or BigQuery

Preferred
- dbt, Terraform

We are unable to sponsor visas for this position. Fully remote.`,
  },
];

export async function seedDesignData() {
  const db = getFirestore();
  const existing = await getDocs(collection(db, "users", UID, "companies"));
  if (!existing.empty) return;

  const profile = {
    targetRoles: ["Software Engineer", "Backend Engineer"],
    locations: [],
    seniority: "entry" as const,
    skills: ["Python", "TypeScript", "React", "PostgreSQL", "Docker", "Kubernetes"],
    minMatch: 30,
    needsSponsorship: true,
    excludeTitles: [],
    notify: true,
    notifyEmail: "alex.rivera@example.com",
  };
  await loadDemoData([]);
  await saveProfile(profile);
  const filters = filtersFor(profile);

  const companies = (await getDocs(collection(db, "users", UID, "companies"))).docs.map((d) => ({ ...(d.data() as object), id: d.id }) as Company);
  const feeds: Record<string, NormalizedJob[]> = {
    greenhouse: [...greenhouse.parse(waymo, { kind: "greenhouse", token: "waymo" }, Date.now(), 0).jobs, ...EXTRA],
    lever: lever.parse(palantir, { kind: "lever", token: "palantir" }, Date.now(), 0).jobs,
    ashby: ashby.parse(openai, { kind: "ashby", token: "openai" }, Date.now(), 0).jobs,
  };
  for (const c of companies) {
    const jobs = feeds[c.ats?.kind ?? ""];
    if (jobs) await applyPlan(c, jobs, filters, { rematch: true });
  }
  // Show a few as genuinely new (posted after the user started watching).
  const jobs = await getDocs(collection(db, "users", UID, "jobs"));
  for (const d of jobs.docs) {
    if (String(d.id).includes("design-")) await updateDoc(doc(db, "users", UID, "jobs", d.id), { isNew: true, notifiedAt: Date.now() });
  }
}
