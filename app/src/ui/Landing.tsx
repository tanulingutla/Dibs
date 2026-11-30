import { Wordmark } from "./Logo";
import { navigate } from "./route";

/** Public home page: what Dibs does and how, then Get started. No sample data. */
export function Landing() {
  return (
    <div className="landing">
      <header className="landing__bar">
        <a href="/" className="landing__home" aria-label="Dibs home">
          <Wordmark size={26} />
        </a>
        <nav className="landing__nav">
          <a className="btn btn--ghost btn--sm" href="/signin" onClick={navigate("/signin")}>
            Sign in
          </a>
          <a className="btn btn--primary btn--sm" href="/signup" onClick={navigate("/signup")}>
            Get started
          </a>
        </nav>
      </header>

      <main>
        <section className="landing__hero">
          <h1>Call dibs on new roles.</h1>
          <p className="landing__sub">
            Dibs watches the job boards of the companies you pick and emails you minutes after a role that fits you is posted, with the
            projects to put on your resume and the skills you're missing.
          </p>
          <div className="landing__cta">
            <a className="btn btn--primary btn--lg" href="/signup" onClick={navigate("/signup")}>
              Get started
            </a>
            <span className="small muted">
              Free. Already have an account?{" "}
              <a href="/signin" onClick={navigate("/signin")}>
                Sign in
              </a>
            </span>
          </div>
        </section>

        <section className="landing__section" aria-labelledby="how">
          <h2 id="how">How it works</h2>
          <ol className="landing__steps">
            <li>
              <span>
                <strong>Say what you're looking for.</strong> Roles, level, locations and skills.
              </span>
            </li>
            <li>
              <span>
                <strong>Add your experience.</strong> Upload your resume, import GitHub projects, or type it in.
              </span>
            </li>
            <li>
              <span>
                <strong>Pick companies.</strong> Type their names. Dibs finds their official job boards and checks them every 2 minutes.
              </span>
            </li>
          </ol>
        </section>

        <section className="landing__section" aria-labelledby="get">
          <h2 id="get">What you get</h2>
          <dl className="landing__features">
            <div>
              <dt>Alerts within minutes</dt>
              <dd>New matching roles by email, linked straight to the company's own application page.</dd>
            </div>
            <div>
              <dt>Your fit for each role</dt>
              <dd>Which required skills your experience shows, what's missing, and whether it asks for more years or sponsorship you need.</dd>
            </div>
            <div>
              <dt>Resumes that stay true</dt>
              <dd>One-page resumes written only from what you entered. Any claim that can't be traced back to you is flagged.</dd>
            </div>
            <div>
              <dt>Every application in one place</dt>
              <dd>Status from saved to offer, who hasn't replied, and how quickly you apply after a role is posted.</dd>
            </div>
          </dl>
        </section>

        <section className="landing__section landing__privacy" aria-labelledby="priv">
          <h2 id="priv">Your data stays yours</h2>
          <p>
            Only you can see what you add. AI runs on your device when your browser supports it. Delete your data or your account any time.{" "}
            <a href="/privacy">Read the Privacy Policy</a>.
          </p>
        </section>
      </main>

      <footer className="landing__foot small muted">
        <span>Dibs</span>
        <a href="/terms">Terms of Use</a>
        <a href="/privacy">Privacy Policy</a>
      </footer>
    </div>
  );
}
