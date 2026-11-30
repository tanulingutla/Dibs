import { createContext, useContext } from "react";

export type Tab = "profile" | "radar" | "tracker" | "autoapply" | "resume" | "vault" | "insights" | "ask" | "settings";

export const TABS: { id: Tab; label: string; title: string; blurb: string }[] = [
  { id: "profile", label: "Profile", title: "Profile", blurb: "What you're looking for. This decides which jobs you see and get emailed about." },
  { id: "vault", label: "Experience", title: "Experience", blurb: "Your jobs, projects and education. Fit scores and resumes use only what's here." },
  { id: "radar", label: "Jobs", title: "Jobs", blurb: "The companies you follow and their open roles that match your profile." },
  { id: "tracker", label: "Applications", title: "Applications", blurb: "Every job you've saved or applied to, and where each one stands." },
  { id: "autoapply", label: "Auto-apply", title: "Auto-apply", blurb: "Let Dibs submit applications for new matching jobs, using answers you save once." },
  { id: "resume", label: "Resume", title: "Resume", blurb: "A one-page resume for a specific job, written only from your Experience." },
  { id: "insights", label: "Insights", title: "Insights", blurb: "How your search is going: replies, interviews, and how quickly you apply." },
  { id: "ask", label: "Ask AI", title: "Ask AI", blurb: "Questions about your own search, answered from your data." },
  { id: "settings", label: "Settings", title: "Settings", blurb: "On-device AI, privacy, and your account." },
];

export interface NavState {
  tab: Tab;
  /** Job focused by a deep link or the "Tailor resume" button. */
  jobId: string | null;
}

export interface Nav extends NavState {
  go: (tab: Tab, jobId?: string | null) => void;
}

export const NavContext = createContext<Nav>({ tab: "radar", jobId: null, go: () => {} });
export const useNav = () => useContext(NavContext);

/** Initial state from the URL: ?tab=..&job=..  (also /open?job=.. links from emails). */
export function navFromUrl(): NavState {
  const p = new URLSearchParams(location.search);
  const tab = p.get("tab") as Tab | null;
  const jobId = p.get("job");
  return { tab: tab && TABS.some((t) => t.id === tab) ? tab : jobId ? "radar" : "radar", jobId };
}
