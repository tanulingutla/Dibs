import { collection, doc, getDocs, setDoc, writeBatch } from "firebase/firestore";
import { createApplication, transition, type Application, type NewVaultRecord, type Status } from "@earlybird/shared";
import { getFirebase } from "../firebase/app";
import { auth } from "../firebase/auth";
import { addCompanies, type Company } from "./radar";
import { saveHeader, saveRecord } from "./vault";

/**
 * Demo data for judges/testers: a fictional candidate's Vault, real public job boards to watch,
 * and a tracker history spanning every status. All clearly fictional; nothing here is a real person.
 */

const DAY = 86_400_000;
const MIN = 60_000;

const VAULT: NewVaultRecord[] = [
  {
    kind: "experience",
    title: "Software Engineer Intern",
    org: "Northwind Logistics",
    location: "Remote",
    start: "2025-06",
    end: "2025-09",
    stack: ["TypeScript", "Node.js", "PostgreSQL", "Docker", "GitHub Actions"],
    responsibilities: [
      "Built a REST API in Node.js and TypeScript for real-time shipment tracking",
      "Designed PostgreSQL schemas and migrations for the tracking service",
      "Set up CI with GitHub Actions running unit and integration tests on every pull request",
    ],
    outcomes: ["Reduced p95 API latency from 800ms to 220ms by adding indexes and query batching", "Service handled 1.2M tracking events per day in production"],
    links: [],
    summary: "",
  },
  {
    kind: "experience",
    title: "Undergraduate Research Assistant",
    org: "State University Robotics Lab",
    location: "Columbus, OH",
    start: "2024-01",
    end: "2025-05",
    stack: ["Python", "ROS", "OpenCV", "PyTorch", "Linux"],
    responsibilities: [
      "Implemented a lane-detection pipeline in Python with OpenCV for a 1/10-scale autonomous car",
      "Trained and evaluated PyTorch object-detection models on lab-collected camera data",
      "Wrote ROS nodes that fused camera and IMU data for localization",
    ],
    outcomes: ["Improved lane-detection accuracy from 81% to 93% on the lab's test track dataset", "Co-authored a workshop paper on low-cost perception for small robots"],
    links: [],
    summary: "",
  },
  {
    kind: "experience",
    title: "Teaching Assistant, Data Structures",
    org: "State University",
    location: "Columbus, OH",
    start: "2023-08",
    end: "2024-05",
    stack: ["Java", "Git"],
    responsibilities: ["Led weekly lab sections for 40 students on trees, graphs and hashing", "Graded assignments and held office hours"],
    outcomes: [],
    links: [],
    summary: "",
  },
  {
    kind: "project",
    title: "Transit Delay Predictor",
    org: "",
    location: "",
    start: "2025-01",
    end: "2025-04",
    stack: ["Python", "pandas", "scikit-learn", "FastAPI", "React"],
    responsibilities: [
      "Built a model predicting city bus delays from GTFS real-time feeds with scikit-learn",
      "Served predictions through a FastAPI backend and a React map front end",
    ],
    outcomes: ["Mean absolute error of 1.8 minutes on a held-out month of data"],
    links: ["https://github.com/example/transit-delay"],
    summary: "",
  },
  {
    kind: "project",
    title: "Campus Marketplace App",
    org: "",
    location: "",
    start: "2024-09",
    end: "2024-12",
    stack: ["React", "Firebase", "TypeScript"],
    responsibilities: ["Built a React app for students to buy and sell textbooks, with Firebase Auth and Firestore", "Implemented search and listing moderation"],
    outcomes: ["Reached 600 registered students in the first semester"],
    links: [],
    summary: "",
  },
  {
    kind: "education",
    title: "B.S. Computer Science",
    org: "State University",
    location: "Columbus, OH",
    start: "2022-08",
    end: "2026-05",
    stack: [],
    responsibilities: [],
    outcomes: [],
    links: [],
    summary: "",
  },
];

const BOARDS = ["https://boards.greenhouse.io/waymo", "https://jobs.lever.co/palantir", "https://jobs.ashbyhq.com/openai"];

type Step = [Status, number];
const APPS: { company: string; title: string; location: string; url: string; postedAt?: number; steps: Step[]; notes?: string }[] = [
  { company: "Waymo", title: "Software Engineer, Perception Infrastructure", location: "Mountain View, CA", url: "https://boards.greenhouse.io/waymo", postedAt: -26 * DAY, steps: [["applied", -26 * DAY + 14 * MIN], ["assessment", -22 * DAY], ["interview", -15 * DAY]] },
  { company: "Palantir", title: "Forward Deployed Software Engineer", location: "New York, NY", url: "https://jobs.lever.co/palantir", postedAt: -21 * DAY, steps: [["applied", -21 * DAY + 41 * MIN], ["rejected", -12 * DAY]] },
  { company: "OpenAI", title: "Software Engineer, Applied AI", location: "San Francisco, CA", url: "https://jobs.ashbyhq.com/openai", postedAt: -18 * DAY, steps: [["applied", -18 * DAY + 3 * 60 * MIN]] },
  { company: "Stripe", title: "Software Engineer, New Grad", location: "Remote, US", url: "https://stripe.com/jobs", steps: [["applied", -30 * DAY], ["interview", -20 * DAY], ["offer", -6 * DAY]], notes: "Referral from a TA." },
  { company: "Duolingo", title: "Software Engineer, Backend", location: "Pittsburgh, PA", url: "https://careers.duolingo.com", steps: [["applied", -16 * DAY]] },
  { company: "Figma", title: "Software Engineer, Infrastructure", location: "San Francisco, CA", url: "https://www.figma.com/careers", steps: [["applied", -9 * DAY], ["assessment", -5 * DAY]] },
  { company: "Notion", title: "Software Engineer, Early Career", location: "New York, NY", url: "https://www.notion.so/careers", steps: [["applied", -4 * DAY]] },
  { company: "Anduril", title: "Software Engineer, Autonomy", location: "Costa Mesa, CA", url: "https://www.anduril.com/careers", steps: [] },
];

function uid() {
  const u = auth().currentUser;
  if (!u) throw new Error("Not signed in");
  return u.uid;
}

export async function loadDemoData(existingCompanies: Company[]): Promise<{ records: number; apps: number; companies: number }> {
  const { db } = getFirebase();
  const now = Date.now();

  await saveHeader({ name: "Alex Rivera (demo)", email: "alex.rivera@example.com", phone: "", location: "Columbus, OH", links: ["github.com/example"] });
  for (const r of VAULT) await saveRecord(r);

  await setDoc(
    doc(db, "users", uid()),
    { filters: { titleKeywords: ["engineer", "developer"], excludeKeywords: ["senior", "staff", "principal", "manager", "director"], locations: [] }, notify: true },
    { merge: true },
  );

  const batch = writeBatch(db);
  for (const a of APPS) {
    const ref = doc(collection(db, "users", uid(), "applications"));
    let app: Application = {
      ...createApplication({ company: a.company, title: a.title, location: a.location, url: a.url, postedAt: a.postedAt ? now + a.postedAt : null, notes: a.notes ?? "", source: a.postedAt ? "radar" : "manual" }, now - 35 * DAY, ref.id),
    };
    for (const [s, dt] of a.steps) app = transition(app, s, s === "applied" && a.postedAt ? "apply" : "user", now + dt, "demo data");
    const { id: _id, ...data } = app;
    batch.set(ref, data);
  }
  await batch.commit();

  const added = await addCompanies(BOARDS, existingCompanies);
  return { records: VAULT.length, apps: APPS.length, companies: added.filter((r) => r.outcome === "added").length };
}

/** Deletes everything Earlybird stores for this user (all subcollections + profile fields). */
export async function deleteAllMyData(): Promise<number> {
  const { db } = getFirebase();
  let n = 0;
  for (const sub of ["applications", "companies", "jobs", "vault", "resumes", "private"]) {
    const snap = await getDocs(collection(db, "users", uid(), sub));
    for (let i = 0; i < snap.docs.length; i += 400) {
      const b = writeBatch(db);
      snap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref));
      await b.commit();
    }
    n += snap.size;
  }
  const b = writeBatch(db);
  b.delete(doc(db, "users", uid()));
  await b.commit();
  return n;
}
