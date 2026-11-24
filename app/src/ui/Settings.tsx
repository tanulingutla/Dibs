import { useEffect, useState } from "react";
import { downloadOnDeviceModel, onDeviceAvailability, type DeviceAvailability } from "../ai/hybrid";
import { usePrivateMode } from "../ai/privacy";
import { rcString } from "../firebase/remoteConfig";
import { Card, ErrorNote, Spinner, Toggle } from "./common";

const STATUS_TEXT: Record<DeviceAvailability, string> = {
  available: "Ready. Gemini Nano is downloaded and AI runs on this device first.",
  downloadable: "Supported but not downloaded yet. Download it to run AI on-device.",
  downloading: "Downloading Gemini Nano…",
  unavailable: "This device cannot run Gemini Nano (hardware or storage). AI will use the cloud.",
  unsupported:
    "Chrome's Prompt API is not exposed here. Use Chrome 139+ and enable chrome://flags/#prompt-api-for-gemini-nano-multimodal-input.",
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
        <p className="muted small">Cloud fallback model: {rcString("cloud_model")} (via Remote Config)</p>
      </Card>
      <Card title="Privacy">
        <Toggle checked={privateMode} onChange={setPrivateMode} label="Private mode: on-device only" />
        <p className="muted small">
          When on, every AI call uses <code>ONLY_ON_DEVICE</code> and fails rather than falling back to the cloud. The
          "Ask" chat is disabled because tool calling needs the cloud. Gmail classification is always on-device,
          whatever this setting says.
        </p>
      </Card>
    </>
  );
}
