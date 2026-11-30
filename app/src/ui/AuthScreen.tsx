import { useState, type FormEvent } from "react";
import { APP_NAME } from "../config";
import { ageOn, authErrorMessage, MIN_AGE, resetPassword, signInWithPassword, signUp } from "../firebase/auth";
import { Spinner } from "./common";
import { Wordmark } from "./Logo";
import { go, navigate } from "./route";
import { IS_EXTENSION } from "../config";

type Mode = "signin" | "signup" | "reset";

/** Sign in, create an account, or reset a password. */
export function AuthScreen({ initialMode = "signup" }: { initialMode?: Mode }) {
  const [mode, setModeState] = useState<Mode>(initialMode);
  // Keep the address bar in step with the form (so Back and shared links work).
  const setMode = (m: Mode) => {
    setModeState(m);
    if (!IS_EXTENSION && m !== "reset") history.replaceState(null, "", m === "signup" ? "/signup" : "/signin");
  };
  return (
    <main className="auth">
      <div className="auth__top">
        <a href="/" className="auth__brand" onClick={IS_EXTENSION ? undefined : navigate("/")} aria-label={`${APP_NAME} home`}>
          <Wordmark size={28} />
        </a>
        {!IS_EXTENSION && (
          <button className="link-btn small" onClick={() => go("/")}>
            ← Back
          </button>
        )}
      </div>
      <p className="auth__lede">{mode === "signin" ? "Welcome back." : "Create your account. It takes a minute."}</p>
      <section className="auth__card" aria-labelledby="auth-title">
        {mode !== "reset" && (
          <div className="auth__switch" role="tablist" aria-label="Account">
            <button role="tab" aria-selected={mode === "signup"} onClick={() => setMode("signup")}>
              Create account
            </button>
            <button role="tab" aria-selected={mode === "signin"} onClick={() => setMode("signin")}>
              Sign in
            </button>
          </div>
        )}
        {mode === "signup" && <SignUpForm />}
        {mode === "signin" && <SignInForm onForgot={() => setMode("reset")} />}
        {mode === "reset" && <ResetForm onBack={() => setMode("signin")} />}
      </section>
      <p className="auth__foot small muted">
        <a href="/terms" target="_blank" rel="noreferrer">
          Terms of Use
        </a>{" "}
        ·{" "}
        <a href="/privacy" target="_blank" rel="noreferrer">
          Privacy Policy
        </a>
      </p>
    </main>
  );
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

function SignUpForm() {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [dob, setDob] = useState("");
  const [terms, setTerms] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const age = dob ? ageOn(dob) : NaN;
  const problems: Record<string, string> = {};
  if (!firstName.trim()) problems.firstName = "Enter your first name.";
  if (!lastName.trim()) problems.lastName = "Enter your last name.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) problems.email = "Enter a valid email address.";
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) problems.password = "At least 8 characters, with a letter and a number.";
  if (confirm !== password || !confirm) problems.confirm = "Passwords don't match.";
  if (!dob) problems.dob = "Enter your date of birth.";
  else if (!(age >= MIN_AGE)) problems.dob = `You need to be at least ${MIN_AGE}.`;
  else if (age > 110) problems.dob = "Check the year.";
  const valid = Object.keys(problems).length === 0;
  const canSubmit = valid && terms && privacy && !busy;
  const show = (k: string) => (touched[k] || touched.submit) && problems[k];
  const blur = (k: string) => () => setTouched((t) => ({ ...t, [k]: true }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched((t) => ({ ...t, submit: true }));
    if (!canSubmit) return;
    setBusy(true);
    setError("");
    try {
      await signUp({ firstName, lastName, email, password, dateOfBirth: dob, acceptedTerms: terms, acceptedPrivacy: privacy });
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  }

  const maxDob = new Date();
  maxDob.setFullYear(maxDob.getFullYear() - MIN_AGE);

  return (
    <form className="auth__form" onSubmit={submit} noValidate>
      <h1 id="auth-title" className="sr-only">
        Create account
      </h1>
      <div className="auth__row">
        <Field label="First name" error={show("firstName")}>
          <input className="input" value={firstName} onChange={(e) => setFirstName(e.target.value)} onBlur={blur("firstName")} autoComplete="given-name" maxLength={60} required />
        </Field>
        <Field label="Last name" error={show("lastName")}>
          <input className="input" value={lastName} onChange={(e) => setLastName(e.target.value)} onBlur={blur("lastName")} autoComplete="family-name" maxLength={60} required />
        </Field>
      </div>
      <Field label="Email" error={show("email")}>
        <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={blur("email")} autoComplete="email" required />
      </Field>
      <Field label="Password" hint="At least 8 characters, with a letter and a number." error={show("password")}>
        <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} onBlur={blur("password")} autoComplete="new-password" required />
      </Field>
      <Field label="Re-enter password" error={show("confirm")}>
        <input className="input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} onBlur={blur("confirm")} autoComplete="new-password" required />
      </Field>
      <Field label="Date of birth" error={show("dob")}>
        <input className="input" type="date" value={dob} onChange={(e) => setDob(e.target.value)} onBlur={blur("dob")} max={isoDate(maxDob)} min="1900-01-01" autoComplete="bday" required />
      </Field>

      <div className="auth__consent">
        <label className="check">
          <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          <span className="check__text">
            I agree to the{" "}
            <a href="/terms" target="_blank" rel="noreferrer">
              Terms of Use
            </a>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={privacy} onChange={(e) => setPrivacy(e.target.checked)} />
          <span className="check__text">
            I have read the{" "}
            <a href="/privacy" target="_blank" rel="noreferrer">
              Privacy Policy
            </a>
          </span>
        </label>
      </div>

      {error && (
        <p className="auth__error" role="alert">
          {error}
        </p>
      )}
      <button className="btn btn--primary btn--lg auth__submit" type="submit" disabled={!canSubmit}>
        {busy && <Spinner label="Creating account" />}
        Create account
      </button>
      {!(terms && privacy) && <p className="small muted auth__note">Check both boxes to create your account.</p>}
    </form>
  );
}

function SignInForm({ onForgot }: { onForgot: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) return setError("Enter your email and password.");
    setBusy(true);
    setError("");
    try {
      await signInWithPassword(email, password);
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="auth__form" onSubmit={submit} noValidate>
      <h1 id="auth-title" className="sr-only">
        Sign in
      </h1>
      <Field label="Email">
        <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
      </Field>
      <Field label="Password">
        <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
      </Field>
      {error && (
        <p className="auth__error" role="alert">
          {error}
        </p>
      )}
      <button className="btn btn--primary btn--lg auth__submit" type="submit" disabled={busy}>
        {busy && <Spinner label="Signing in" />}
        Sign in
      </button>
      <button type="button" className="link-btn small auth__forgot" onClick={onForgot}>
        Forgot your password?
      </button>
    </form>
  );
}

function ResetForm({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim()) return setError("Enter the email you signed up with.");
    setBusy(true);
    setError("");
    try {
      await resetPassword(email);
      setSent(true);
    } catch (err) {
      // Don't reveal whether an account exists for this email.
      if ((err as { code?: string }).code === "auth/user-not-found") setSent(true);
      else setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth__form" onSubmit={submit} noValidate>
      <h1 id="auth-title" className="auth__title">
        Reset your password
      </h1>
      {sent ? (
        <p>If an account exists for {email.trim()}, a reset link is on its way. Check your inbox.</p>
      ) : (
        <>
          <Field label="Email">
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
          </Field>
          {error && (
            <p className="auth__error" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn--primary btn--lg auth__submit" type="submit" disabled={busy}>
            {busy && <Spinner label="Sending" />}
            Send reset link
          </button>
        </>
      )}
      <button type="button" className="link-btn small auth__forgot" onClick={onBack}>
        Back to sign in
      </button>
    </form>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | false; children: React.ReactNode }) {
  return (
    <label className={`field ${error ? "field--error" : ""}`}>
      <span>{label}</span>
      {children}
      {error ? <span className="field__error">{error}</span> : hint ? <span className="small muted">{hint}</span> : null}
    </label>
  );
}
