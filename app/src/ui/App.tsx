import { useEffect, useState } from "react";
import { APP_NAME, IS_EXTENSION, missingConfig } from "../config";
import { signIn, signOut, watchUser, type User } from "../firebase/auth";
import { initRemoteConfig } from "../firebase/remoteConfig";
import { usePrivateMode } from "../ai/privacy";
import { ErrorNote, Spinner } from "./common";
import { JdQuickRead } from "./JdQuickRead";
import { Settings } from "./Settings";
import { Tracker } from "./Tracker";

type Tab = "tracker" | "ai" | "settings";

const TABS: { id: Tab; label: string }[] = [
  { id: "tracker", label: "Tracker" },
  { id: "ai", label: "Read a JD" },
  { id: "settings", label: "Settings" },
];

export function App() {
  if (missingConfig.length) return <SetupNeeded />;
  return <AuthGate />;
}

function AuthGate() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    initRemoteConfig();
    return watchUser(setUser);
  }, []);

  if (user === undefined)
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
      <Logo size={48} />
      <h1>{APP_NAME}</h1>
      <p className="signin__pitch">
        Catch new jobs within minutes. Apply with an honest, tailored resume. Track every application. AI runs on your
        device first.
      </p>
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
  const [tab, setTab] = useState<Tab>("tracker");
  const [privateMode] = usePrivateMode();
  return (
    <div className={`shell ${IS_EXTENSION ? "shell--panel" : "shell--web"}`}>
      <header className="topbar">
        <div className="brand">
          <Logo size={22} />
          <span>{APP_NAME}</span>
        </div>
        {privateMode && (
          <span className="chip chip--private" title="All AI runs on-device only">
            Private
          </span>
        )}
        <div className="topbar__spacer" />
        <button className="btn btn--ghost btn--sm" onClick={signOut} title={user.email ?? ""}>
          Sign out
        </button>
      </header>
      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className="tab" onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>
      <main className="content">
        {tab === "tracker" && <Tracker />}
        {tab === "ai" && <JdQuickRead />}
        {tab === "settings" && <Settings />}
      </main>
    </div>
  );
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
