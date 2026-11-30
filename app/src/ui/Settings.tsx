import { useEffect, useState } from "react";
import { authErrorMessage, deleteAccount } from "../firebase/auth";
import { downloadOnDeviceModel, onDeviceAvailability, type DeviceAvailability } from "../ai/hybrid";
import { usePrivateMode } from "../ai/privacy";
import { rcString } from "../firebase/remoteConfig";
import { deleteAllMyData } from "../data/account";
import { Card, ErrorNote, Spinner, Toggle } from "./common";

const STATUS_TEXT: Record<DeviceAvailability, string> = {
  available: "Ready. Gemini Nano is downloaded, so AI runs on this device first.",
  downloadable: "Supported but not downloaded yet. Download it to run AI on-device.",
  downloading: "Downloading Gemini Nano…",
  unavailable: "This device can't run Gemini Nano (hardware or storage). AI will use the cloud.",
  unsupported: "Chrome's Prompt API isn't available here. In Chrome, enable chrome://flags/#prompt-api-for-gemini-nano (and #prompt-api-for-gemini-nano-multimodal-input), then relaunch.",
};

export function Settings() {
  const [privateMode, setPrivateMode] = usePrivateMode();
  const [status, setStatus] = useState<DeviceAvailability | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    onDeviceAvailability().then(setStatus);
  }, []);

  async function download() {
    setError(null);
    setProgress(0);
    try {
      await downloadOnDeviceModel(setProgress);
      setStatus(await onDeviceAvailability());
    } catch (e) {
      setError(e);
    } finally {
      setProgress(null);
    }
  }

  return (
    <>
      <Card title="On-device AI">
        <p className="status-line">
          <span className={`dot dot--${status === "available" ? "ok" : status === "downloadable" || status === "downloading" ? "warn" : "off"}`} />
          {status ? STATUS_TEXT[status] : <Spinner label="Checking" />}
        </p>
        {(status === "downloadable" || status === "downloading") && (
          <button className="btn btn--primary" onClick={download} disabled={progress !== null}>
            {progress !== null ? `Downloading… ${progress}%` : "Download Gemini Nano"}
          </button>
        )}
        {progress !== null && <progress className="progress" max={100} value={progress} />}
        {error ? <ErrorNote error={error} /> : null}
        <table className="table table--compact">
          <tbody>
            <tr><th scope="row">Job skills, scoring, bullets, verification, page scan</th><td>On-device first, cloud fallback</td></tr>
            <tr><th scope="row">Gmail classification</th><td>On-device only (rules if Nano is unavailable)</td></tr>
            <tr><th scope="row">Ask (function calling)</th><td>Cloud only (Nano has no tools)</td></tr>
          </tbody>
        </table>
        <p className="muted small">
          Cloud models (set in Remote Config): {rcString("cloud_model")} for quick extraction, {rcString("cloud_model_quality")} for writing and fact checks,{" "}
          {rcString("chat_model")} for Ask.
        </p>
      </Card>

      <Card title="Privacy">
        <Toggle checked={privateMode} onChange={setPrivateMode} label="Private mode: on-device only" />
        <p className="muted small">
          Every AI call uses <code>InferenceMode.ONLY_ON_DEVICE</code> and fails instead of falling back to the cloud. Ask is turned off
          because tool calling needs the cloud.
        </p>
      </Card>

      <AccountCard />
    </>
  );
}

/** Your data and account. Deleting the account needs your password (Firebase requires a recent sign-in). */
function AccountCard() {
  const [busy, setBusy] = useState<"data" | "account" | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState("");

  return (
    <Card title="Account">
      <div className="account-row">
        <div>
          <strong>Delete all my data</strong>
          <p className="small muted">Removes your profile details, experience, companies, jobs, applications and resumes. Your account stays.</p>
        </div>
        <button
          className="btn btn--sm btn--danger"
          disabled={!!busy}
          onClick={async () => {
            if (!confirm("Delete all your Earlybird data? This can't be undone.")) return;
            setBusy("data");
            setError("");
            try {
              const n = await deleteAllMyData();
              setMsg(`Deleted ${n} items.`);
            } catch (e) {
              setError(authErrorMessage(e));
            } finally {
              setBusy(null);
            }
          }}
        >
          {busy === "data" && <Spinner label="Deleting" />}
          Delete data
        </button>
      </div>
      <div className="account-row">
        <div>
          <strong>Delete my account</strong>
          <p className="small muted">Closes your account and deletes everything stored for it. Alerts stop immediately.</p>
        </div>
        {!confirming && (
          <button className="btn btn--sm btn--danger" disabled={!!busy} onClick={() => setConfirming(true)}>
            Delete account
          </button>
        )}
      </div>
      {confirming && (
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy("account");
            setError("");
            try {
              await deleteAccount(password);
            } catch (err) {
              setError(authErrorMessage(err));
              setBusy(null);
            }
          }}
        >
          <input
            className="input"
            type="password"
            placeholder="Your password"
            aria-label="Your password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{ maxWidth: 240 }}
          />
          <button className="btn btn--sm btn--danger" type="submit" disabled={!password || !!busy}>
            {busy === "account" && <Spinner label="Deleting account" />}
            Permanently delete
          </button>
          <button className="btn btn--ghost btn--sm" type="button" onClick={() => { setConfirming(false); setPassword(""); }}>
            Cancel
          </button>
        </form>
      )}
      {msg && <p className="small ok-text" role="status">{msg}</p>}
      {error && <p className="auth__error" role="alert">{error}</p>}
    </Card>
  );
}
