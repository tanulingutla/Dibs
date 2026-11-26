import { useEffect, useState } from "react";
import {
  collection,
  deleteDoc,
  getDocs,
  limit,
  where,
  doc,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import {
  createApplication,
  transition,
  type Application,
  type ChangeSource,
  type NewApplication,
  type Status,
} from "@earlybird/shared";
import { getFirebase } from "../firebase/app";
import { auth } from "../firebase/auth";

function uid(): string {
  const u = auth().currentUser;
  if (!u) throw new Error("Not signed in");
  return u.uid;
}

function appsCol(userId = uid()) {
  return collection(getFirebase().db, "users", userId, "applications");
}

export async function addApplication(input: NewApplication): Promise<string> {
  const ref = doc(appsCol());
  const app = createApplication(input, Date.now(), ref.id);
  const { id: _id, ...data } = app;
  await setDoc(ref, data);
  return ref.id;
}

/** Status change inside a transaction so manual edits and Gmail sync can't clobber each other. */
export async function setStatus(id: string, to: Status, by: ChangeSource = "user", note?: string, at = Date.now()): Promise<void> {
  const { db } = getFirebase();
  const ref = doc(appsCol(), id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Application not found");
    const current = { id, ...(snap.data() as Omit<Application, "id">) };
    const next = transition(current, to, by, at, note);
    if (next === current) return;
    const { id: _id, ...data } = next;
    tx.set(ref, data);
  });
}

/** The tracker card for a radar job, if one exists. */
export async function findByJobId(jobId: string): Promise<Application | null> {
  const snap = await getDocs(query(appsCol(), where("jobId", "==", jobId), limit(1)));
  const d = snap.docs[0];
  return d ? { id: d.id, ...(d.data() as Omit<Application, "id">) } : null;
}

export interface JobLike {
  id: string;
  company: string;
  title: string;
  url: string;
  applyUrl: string;
  location: string;
  postedAt: number | null;
  postedAtPrecision?: "exact" | "day" | "unknown";
}

/**
 * Create (or reuse) the tracker card for a radar job. With status "applied" this records an
 * "Apply button" status change, which powers the applied-within-X-minutes-of-posting stat.
 */
export async function trackJob(job: JobLike, status: "found" | "applied"): Promise<string> {
  const existing = await findByJobId(job.id);
  if (existing) {
    if (status === "applied") await setStatus(existing.id, "applied", "apply");
    return existing.id;
  }
  const id = await addApplication({
    company: job.company,
    title: job.title,
    url: job.applyUrl || job.url,
    location: job.location,
    status: "found",
    source: "radar",
    jobId: job.id,
    // Only exact posting times feed the "applied within X minutes of posting" stat.
    postedAt: job.postedAtPrecision === "day" || job.postedAtPrecision === "unknown" ? null : job.postedAt,
  });
  if (status === "applied") await setStatus(id, "applied", "apply");
  return id;
}

export type EditableFields = Partial<Pick<Application, "company" | "title" | "url" | "location" | "notes" | "appliedAt">>;

export async function updateApplication(id: string, fields: EditableFields): Promise<void> {
  await updateDoc(doc(appsCol(), id), { ...fields, updatedAt: Date.now() });
}

export async function deleteApplication(id: string): Promise<void> {
  await deleteDoc(doc(appsCol(), id));
}

export interface LiveList<T> {
  items: T[];
  loading: boolean;
  error: Error | null;
}

/** Live list of the signed-in user's applications, newest activity first. */
export function useApplications(): LiveList<Application> {
  const [state, setState] = useState<LiveList<Application>>({ items: [], loading: true, error: null });
  useEffect(() => {
    let unsub = () => {};
    try {
      unsub = onSnapshot(
        query(appsCol(), orderBy("updatedAt", "desc")),
        (snap) =>
          setState({
            items: snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Application, "id">) })),
            loading: false,
            error: null,
          }),
        (error) => setState((s) => ({ ...s, loading: false, error })),
      );
    } catch (e) {
      setState({ items: [], loading: false, error: e as Error });
    }
    return () => unsub();
  }, []);
  return state;
}
