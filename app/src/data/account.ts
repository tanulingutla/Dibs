import { collection, deleteField, doc, getDocs, setDoc, writeBatch } from "firebase/firestore";
import { getFirebase } from "../firebase/app";
import { auth } from "../firebase/auth";

function uid(): string {
  const u = auth().currentUser;
  if (!u) throw new Error("Not signed in");
  return u.uid;
}

/** Deletes everything Dibs stores for this user (all subcollections + profile fields). */
export async function deleteAllMyData(): Promise<number> {
  const { db } = getFirebase();
  let n = 0;
  for (const sub of ["applications", "companies", "jobs", "vault", "resumes", "private", "autoApply"]) {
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
