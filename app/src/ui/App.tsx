import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { APP_NAME, IS_EXTENSION, env, missingConfig } from "../config";
import { signIn, signOut, watchUser, type User } from "../firebase/auth";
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
import { Resume } from "./Resume";
import { Settings } from "./Settings";
import { Tracker } from "./Tracker";
import { Vault } from "./Vault";

export function App() {
  if (missingConfig.length) return <SetupNeeded />;
  return <AuthGate />;
}

function AuthGate() {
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
  if (!user) return <SignIn />;
  return <Shell user={user} />;
}

function SignIn() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <main className="signin">
      <Logo size={52} />
      <h1>{APP_NAME}</h1>
      <p className="signin__pitch">Catch new jobs within minutes. Apply with an honest, tailored resume. Track every application.</p>
      <ul className="signin__points">
        <li>Watches official job feeds every 2 minutes and emails you new matches</li>
        <li>Resumes written only from your own records, with every claim checked</li>
        <li>AI runs on your device first (Gemini Nano); your emails never leave it</li>
      </ul>
      <button
        className="btn btn--primary btn--lg"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await signIn();
          } catch (e) {
            setError(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Spinner label="Signing in" /> : null}
        Sign in with Google
      </button>
      {error ? <ErrorNote error={error} /> : null}
    </main>
  );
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
            <Logo size={22} />
            <span>{APP_NAME}</span>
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
          <button className="btn btn--ghost btn--sm" onClick={signOut} title={user.email ?? ""}>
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
          {!IS_EXTENSION && <OpenInExtension />}
          {nav.tab === "profile" && <Profile />}
          {nav.tab === "radar" && <Radar />}
          {nav.tab === "tracker" && <TrackerTab />}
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
      <GmailSync apps={items} />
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
  return <div className="note note--info">Opened this job in the Earlybird extension. You can also work on it here.</div>;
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

export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="logo">
      <circle cx="16" cy="16" r="15" fill="var(--accent)" />
      <path d="M9 18.5c2.5-6 8-8.5 14-7.5-2 1.2-3.2 2.8-3.6 4.6 1.4.2 2.6.8 3.6 1.9-4.5.6-8.8 2.4-12 5.5-.9-1.4-1.6-2.9-2-4.5z" fill="var(--on-accent)" />
      <circle cx="20.5" cy="13.2" r="1.1" fill="var(--accent)" />
    </svg>
  );
}
