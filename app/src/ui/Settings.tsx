import { useEffect, useState } from "react";
import { deleteAccount } from "../firebase/auth";
import { downloadOnDeviceModel, onDeviceAvailability, type DeviceAvailability } from "../ai/hybrid";
import { usePrivateMode } from "../ai/privacy";
import { rcString } from "../firebase/remoteConfig";
import { deleteAllMyData, loadDemoData } from "../data/demo";
import { useCompanies } from "../data/radar";
import { IS_EXTENSION } from "../config";
import { Card, ErrorNote, Spinner, Toggle } from "./common";
import { JdQuickRead } from "./JdQuickRead";
import { useNav } from "./nav";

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

      <Card title="Try the AI">
        <JdQuickRead embedded />
      </Card>

      <DataCard />
    </>
  );
}

function DataCard() {
  const companies = useCompanies();
  const { go } = useNav();
  const [busy, setBusy] = useState<"demo" | "delete" | "account" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  return (
    <Card title="Your data">
      <p className="small muted">
        Demo data adds a fictional candidate's Vault, a tracker history across every status, and three real public job boards (Waymo,
        Palantir, OpenAI) to watch.
      </p>
      <div className="row">
        <button
          className="btn btn--sm"
          disabled={!!busy || companies.loading}
          onClick={async () => {
            setBusy("demo");
            setError(null);
            try {
              const r = await loadDemoData(companies.items);
              setMsg(`Added ${r.records} Vault records, ${r.apps} applications and ${r.companies} companies.`);
            } catch (e) {
              setError(e);
            } finally {
              setBusy(null);
            }
          }}
        >
          {busy === "demo" && <Spinner label="Loading" />}
          Load demo data
        </button>
        <button
          className="btn btn--ghost btn--sm btn--danger"
          disabled={!!busy}
          onClick={async () => {
            if (!confirm("Delete everything Earlybird stores for you: tracker, radar, Vault and resumes? This can't be undone.")) return;
            setBusy("delete");
            setError(null);
            try {
              const n = await deleteAllMyData();
              setMsg(`Deleted ${n} items.`);
            } catch (e) {
              setError(e);
            } finally {
              setBusy(null);
            }
          }}
        >
          {busy === "delete" && <Spinner label="Deleting" />}
          Delete all my data
        </button>
        <button
          className="btn btn--ghost btn--sm btn--danger"
          disabled={!!busy}
          onClick={async () => {
            if (!confirm("Delete your Earlybird account and everything stored for it? Alerts stop immediately. This can't be undone.")) return;
            setBusy("account");
            setError(null);
            try {
              await deleteAccount();
            } catch (e) {
              setError(e);
              setBusy(null);
            }
          }}
        >
          {busy === "account" && <Spinner label="Deleting account" />}
          Delete my account
        </button>
      </div>
      {msg && (
        <p className="small ok-text" role="status">
          {msg}{" "}
          {msg.startsWith("Added") && (
            <button className="link-btn" onClick={() => go("radar")}>
              Open Radar
            </button>
          )}
        </p>
      )}
      {error ? <ErrorNote error={error} /> : null}
      {!IS_EXTENSION && <p className="small muted">Tip: the Chrome extension adds "Import open tabs", AI page scans and on-device Gmail updates.</p>}
    </Card>
  );
}
