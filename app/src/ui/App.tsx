import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { APP_NAME, IS_EXTENSION, env, missingConfig } from "../config";
import { refreshUser, resendVerification, signOut, watchUser, type User } from "../firebase/auth";
import { initRemoteConfig } from "../firebase/remoteConfig";
import { usePrivateMode } from "../ai/privacy";
import { useApplications } from "../data/applications";
import { hasProfile } from "../data/profile";
import { ErrorNote, Spinner } from "./common";
import { Ask } from "./Ask";
import { GmailSync } from "./GmailSync";
import { Insights } from "./Insights";
import { NavContext, TABS, navFromUrl, type Nav, type NavState, type Tab } from "./nav";
import { Profile } from "./Profile";
import { Radar } from "./Radar";
import { Logo, Wordmark } from "./Logo";
import { AuthScreen } from "./AuthScreen";
import { Landing } from "./Landing";
import { usePath } from "./route";
import { Privacy, Terms } from "./Legal";
import { Resume } from "./Resume";
import { Settings } from "./Settings";
import { AutoApply } from "./AutoApply";
import { Tracker } from "./Tracker";
import { Vault } from "./Vault";

export function App() {
  // Public pages (no sign-in needed).
  const path = usePath();
  if (path === "/privacy") return <Privacy />;
  if (path === "/terms") return <Terms />;

  if (missingConfig.length) return <SetupNeeded />;
  return <AuthGate path={path} />;
}

function AuthGate({ path }: { path: string }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [rcReady, setRcReady] = useState(false);
  useEffect(() => {
    initRemoteConfig().finally(() => setRcReady(true));
    return watchUser(setUser);
  }, []);

  if (user === undefined || !rcReady)
    return (
      <div className="center">
        <Spinner label="Starting" />
      </div>
    );
  if (!user) {
    // The extension's side panel goes straight to sign-in; the website shows the home page first.
    if (path === "/signup" || path === "/signin" || IS_EXTENSION) return <AuthScreen key={path} initialMode={path === "/signup" ? "signup" : "signin"} />;
    return <Landing />;
  }
  if (path === "/signup" || path === "/signin") history.replaceState(null, "", "/");
  return <Shell user={user} />;
}

function Shell({ user }: { user: User }) {
  const [nav, setNav] = useState<NavState>(navFromUrl);
  const [privateMode] = usePrivateMode();
  const value: Nav = useMemo(() => ({ ...nav, go: (tab: Tab, jobId: string | null = null) => setNav({ tab, jobId }) }), [nav]);

  // First run: send new users to Profile (unless a link asked for a specific tab or job).
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    if (p.get("tab") || p.get("job")) return;
    hasProfile()
      .then((ok) => !ok && setNav((n) => (n.tab === "radar" && !n.jobId ? { tab: "profile", jobId: null } : n)))
      .catch(() => {});
  }, []);

  // On narrow screens the tab bar scrolls sideways: keep the active tab visible (horizontal scroll only).
  const tabsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const bar = tabsRef.current;
    const active = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!bar || !active) return;
    const left = active.offsetLeft - bar.offsetLeft;
    if (left < bar.scrollLeft || left + active.offsetWidth > bar.scrollLeft + bar.clientWidth) {
      bar.scrollTo({ left: Math.max(0, left - 24), behavior: "smooth" });
    }
  }, [nav.tab]);

  // Keep the URL in sync so reloads and shared links land on the same tab.
  useEffect(() => {
    const p = new URLSearchParams();
    if (nav.tab !== "radar") p.set("tab", nav.tab);
    if (nav.jobId) p.set("job", nav.jobId);
    const path = location.pathname.replace(/\/open$/, "/");
    history.replaceState(null, "", `${path}${p.toString() ? `?${p}` : ""}`);
  }, [nav]);

  return (
    <NavContext.Provider value={value}>
      <div className={`shell ${IS_EXTENSION ? "shell--panel" : "shell--web"}`}>
        <header className="topbar">
          <div className="brand">
            <Wordmark size={22} />
          </div>
          {privateMode && (
            <button className="chip chip--private" title="All AI runs on-device only" onClick={() => value.go("settings")}>
              Private
            </button>
          )}
          <div className="topbar__spacer" />
          {IS_EXTENSION && (
            <a className="btn btn--ghost btn--sm" href={env.dashboardUrl} target="_blank" rel="noreferrer" title="Open the full dashboard">
              Dashboard ↗
            </a>
          )}
          <span className="topbar__user small muted" title={user.email ?? ""}>
            {user.displayName || user.email}
          </span>
          <button className="btn btn--ghost btn--sm" onClick={signOut}>
            Sign out
          </button>
        </header>
        <nav className="tabs" role="tablist" aria-label="Sections" ref={tabsRef}>
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={nav.tab === t.id}
              className="tab"
              onClick={() => value.go(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <main className={`content content--${WIDE_TABS.has(nav.tab) ? "wide" : "narrow"}`} role="tabpanel">
          <TabBoundary key={nav.tab}>
          {!user.emailVerified && <VerifyEmail email={user.email ?? ""} />}
          {!IS_EXTENSION && <OpenInExtension />}
          <PageHead tab={nav.tab} />
          {nav.tab === "profile" && <Profile />}
          {nav.tab === "radar" && <Radar />}
          {nav.tab === "tracker" && <TrackerTab />}
          {nav.tab === "autoapply" && <AutoApply />}
          {nav.tab === "resume" && <Resume key={nav.jobId ?? "none"} />}
          {nav.tab === "vault" && <Vault />}
          {nav.tab === "insights" && <Insights />}
          {nav.tab === "ask" && <Ask />}
          {nav.tab === "settings" && <Settings />}
          </TabBoundary>
        </main>
      </div>
    </NavContext.Provider>
  );
}

/** Each page opens with its name and one line on what it's for, so features are easy to tell apart. */
function PageHead({ tab }: { tab: Tab }) {
  const t = TABS.find((x) => x.id === tab)!;
  return (
    <header className="page-head">
      <h1>{t.title}</h1>
      <p>{t.blurb}</p>
    </header>
  );
}

/** Alerts only go to verified addresses, so new accounts confirm their email first. */
function VerifyEmail({ email }: { email: string }) {
  const [state, setState] = useState<"idle" | "sent" | "checking" | "notyet">("idle");
  return (
    <div className="note note--info verify" role="status">
      <span>
        Confirm your email to get job alerts. We sent a link to <strong>{email}</strong>.
        {state === "sent" && " Sent again."}
        {state === "notyet" && " Not confirmed yet. Open the link in the email, then try again."}
      </span>
      <span className="row row--tight">
        <button
          className="btn btn--sm"
          disabled={state === "checking"}
          onClick={async () => {
            setState("checking");
            const u = await refreshUser().catch(() => null);
            if (u?.emailVerified) location.reload();
            else setState("notyet");
          }}
        >
          I've confirmed
        </button>
        <button className="btn btn--ghost btn--sm" onClick={() => resendVerification().then(() => setState("sent")).catch(() => setState("idle"))}>
          Resend link
        </button>
      </span>
    </div>
  );
}

/** Wide layouts for list/dashboard tabs; forms stay at a readable width. */
const WIDE_TABS = new Set<Tab>(["radar", "tracker", "insights", "vault"]);

/** One broken tab shows an error instead of blanking the whole app. */
class TabBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="note note--error" role="alert">
        This section hit an error: {this.state.error.message}.{" "}
        <button className="link-btn" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </div>
    );
  }
}

function TrackerTab() {
  const { items } = useApplications();
  return (
    <>
      {IS_EXTENSION && <GmailSync apps={items} />}
      <Tracker />
    </>
  );
}

/** Email deep links land on the dashboard (/open?job=...). If the extension is installed, hand off to it. */
function OpenInExtension() {
  const [state, setState] = useState<"idle" | "opened" | "absent">("idle");
  const extId = import.meta.env.VITE_EXTENSION_ID as string | undefined;
  const job = new URLSearchParams(location.search).get("job");
  const fromEmail = location.pathname.endsWith("/open");

  useEffect(() => {
    if (!fromEmail || !job || !extId) return;
    const rt = (globalThis as unknown as { chrome?: { runtime?: { sendMessage?: (...a: unknown[]) => void; lastError?: unknown } } }).chrome?.runtime;
    if (!rt?.sendMessage) return setState("absent");
    try {
      rt.sendMessage(extId, { type: "earlybird:open-job", jobId: job }, (res: { ok?: boolean } | undefined) => setState(res?.ok ? "opened" : "absent"));
    } catch {
      setState("absent");
    }
  }, [fromEmail, job, extId]);

  if (state !== "opened") return null;
  return <div className="note note--info">Opened this job in the Dibs extension. You can also work on it here.</div>;
}

function SetupNeeded() {
  return (
    <main className="signin">
      <Logo size={40} />
      <h1>Setup needed</h1>
      <p>
        Missing Firebase config: <code>{missingConfig.join(", ")}</code>.
      </p>
      <p className="muted">
        Copy <code>app/.env.example</code> to <code>app/.env.local</code>, fill it in, and rebuild.
      </p>
    </main>
  );
}

