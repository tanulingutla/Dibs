import { createContext, useContext } from "react";

export type Tab = "profile" | "radar" | "tracker" | "resume" | "vault" | "insights" | "ask" | "settings";

export const TABS: { id: Tab; label: string }[] = [
  { id: "profile", label: "Profile" },
  { id: "radar", label: "Radar" },
  { id: "tracker", label: "Tracker" },
  { id: "resume", label: "Resume" },
  { id: "vault", label: "Vault" },
  { id: "insights", label: "Insights" },
  { id: "ask", label: "Ask" },
  { id: "settings", label: "Settings" },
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
