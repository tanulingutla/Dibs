/**
 * DESIGN MODE ONLY (vite --mode design). A small in-memory stand-in for the parts of firebase/firestore the
 * app uses, so every screen can be rendered and screenshotted with realistic data and no account.
 * Persisted to localStorage so a page reload keeps the data.
 */
type Data = Record<string, unknown>;
type Listener = () => void;

const KEY = "earlybird-design-store";
const store = new Map<string, Data>(load());
const listeners = new Set<Listener>();

function load(): [string, Data][] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}
let saveTimer: ReturnType<typeof setTimeout> | undefined;
function changed() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify([...store]));
    } catch {
      /* storage full or blocked: in-memory still works */
    }
  }, 50);
  queueMicrotask(() => listeners.forEach((l) => l()));
}

export type Firestore = { kind: "db" };
const DB: Firestore = { kind: "db" };
export const getFirestore = () => DB;

export interface CollectionReference { kind: "col"; path: string; id: string }
export interface DocumentReference { kind: "doc"; path: string; id: string; parent: CollectionReference }
type Constraint =
  | { kind: "where"; field: string | typeof DOC_ID; op: string; value: unknown }
  | { kind: "orderBy"; field: string; dir: "asc" | "desc" }
  | { kind: "limit"; n: number };
export interface Query { kind: "query"; col: CollectionReference; constraints: Constraint[] }

const DOC_ID = Symbol("documentId");
export const documentId = () => DOC_ID;

const join = (base: unknown, segs: string[]) => [...(typeof base === "object" && base && "path" in base ? [(base as { path: string }).path] : []), ...segs].join("/");

export function collection(base: Firestore | DocumentReference, ...segs: string[]): CollectionReference {
  const path = join(base, segs);
  return { kind: "col", path, id: path.split("/").pop()! };
}

let autoId = 0;
export function doc(base: Firestore | CollectionReference | DocumentReference, ...segs: string[]): DocumentReference {
  let path: string;
  if ((base as CollectionReference).kind === "col" && segs.length === 0) path = `${(base as CollectionReference).path}/${Date.now().toString(36)}${(autoId++).toString(36)}`;
  else path = join(base, segs);
  const parts = path.split("/");
  return { kind: "doc", path, id: parts.pop()!, parent: { kind: "col", path: parts.join("/"), id: parts[parts.length - 1] } };
}

export const where = (field: string | typeof DOC_ID, op: string, value: unknown): Constraint => ({ kind: "where", field, op, value });
export const orderBy = (field: string, dir: "asc" | "desc" = "asc"): Constraint => ({ kind: "orderBy", field, dir });
export const limit = (n: number): Constraint => ({ kind: "limit", n });
export const query = (col: CollectionReference, ...constraints: Constraint[]): Query => ({ kind: "query", col, constraints });
export const serverTimestamp = () => Date.now();

const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function snapOf(ref: DocumentReference) {
  const data = store.get(ref.path);
  return { id: ref.id, ref, exists: () => data !== undefined, data: () => (data ? clone(data) : undefined) };
}

function run(q: Query | CollectionReference) {
  const col = q.kind === "col" ? q : q.col;
  const constraints = q.kind === "col" ? [] : q.constraints;
  const prefix = `${col.path}/`;
  let rows = [...store.keys()]
    .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
    .map((p) => doc(DB, ...p.split("/")));
  for (const c of constraints) {
    if (c.kind !== "where") continue;
    rows = rows.filter((r) => {
      const v = c.field === DOC_ID ? r.id : (store.get(r.path) as Data)[c.field as string];
      if (c.op === "==") return v === c.value;
      if (c.op === "in") return (c.value as unknown[]).includes(v);
      if (c.op === "array-contains") return Array.isArray(v) && v.includes(c.value);
      return true;
    });
  }
  for (const c of constraints) {
    if (c.kind !== "orderBy") continue;
    rows.sort((a, b) => {
      const va = (store.get(a.path) as Data)[c.field] as number | string;
      const vb = (store.get(b.path) as Data)[c.field] as number | string;
      return (va > vb ? 1 : va < vb ? -1 : 0) * (c.dir === "desc" ? -1 : 1);
    });
  }
  const lim = constraints.find((c) => c.kind === "limit") as { n: number } | undefined;
  if (lim) rows = rows.slice(0, lim.n);
  const docs = rows.map(snapOf);
  return { docs, size: docs.length, empty: docs.length === 0, forEach: (f: (d: (typeof docs)[number]) => void) => docs.forEach(f) };
}

export async function getDoc(ref: DocumentReference) {
  return snapOf(ref);
}
export async function getDocs(q: Query | CollectionReference) {
  return run(q);
}

function setNow(ref: DocumentReference, data: Data, opts?: { merge?: boolean }) {
  store.set(ref.path, opts?.merge ? { ...(store.get(ref.path) ?? {}), ...clone(data) } : clone(data));
}
function updateNow(ref: DocumentReference, patch: Data) {
  const cur = store.get(ref.path);
  if (!cur) throw new Error(`No document to update: ${ref.path}`);
  const next = { ...cur };
  for (const [k, v] of Object.entries(clone(patch))) {
    if (k.includes(".")) {
      const [a, b] = k.split(".");
      next[a] = { ...((next[a] as Data) ?? {}), [b]: v };
    } else next[k] = v;
  }
  store.set(ref.path, next);
}

export async function setDoc(ref: DocumentReference, data: Data, opts?: { merge?: boolean }) {
  setNow(ref, data, opts);
  changed();
}
export async function updateDoc(ref: DocumentReference, patch: Data) {
  updateNow(ref, patch);
  changed();
}
export async function deleteDoc(ref: DocumentReference) {
  store.delete(ref.path);
  changed();
}

export function writeBatch() {
  const ops: (() => void)[] = [];
  return {
    set: (ref: DocumentReference, data: Data, opts?: { merge?: boolean }) => void ops.push(() => setNow(ref, data, opts)),
    update: (ref: DocumentReference, patch: Data) => void ops.push(() => updateNow(ref, patch)),
    delete: (ref: DocumentReference) => void ops.push(() => store.delete(ref.path)),
    commit: async () => {
      ops.forEach((o) => o());
      changed();
    },
  };
}

export async function runTransaction<T>(_db: Firestore, fn: (tx: { get: typeof getDoc; set: typeof setNow; update: typeof updateNow }) => Promise<T>) {
  const out = await fn({ get: getDoc, set: setNow, update: updateNow });
  changed();
  return out;
}

export function onSnapshot(target: Query | CollectionReference | DocumentReference, next: (s: never) => void) {
  const emit = () => next((target.kind === "doc" ? snapOf(target) : run(target)) as never);
  listeners.add(emit);
  queueMicrotask(emit);
  return () => listeners.delete(emit);
}

/** Wipe all design data (used by the screenshot script between runs). */
export function resetDesignStore() {
  store.clear();
  changed();
}
