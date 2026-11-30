import { getFunctions, httpsCallable } from "firebase/functions";
import { getFirebase } from "../firebase/app";

/** Ask the server to email a real-format alert (built from jobs on your radar) to your sign-in address. */
export async function sendTestAlert(): Promise<{ sentTo: string; jobs: number; resumes: number }> {
  const call = httpsCallable<void, { sentTo: string; jobs: number; resumes: number }>(getFunctions(getFirebase().app, "us-central1"), "testAlert");
  return (await call()).data;
}
