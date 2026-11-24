import type { AiMeta } from "../ai/hybrid";

const LABEL: Record<AiMeta["source"], string> = {
  on_device: "On-device",
  in_cloud: "Cloud",
  unknown: "Unknown source",
};

export function AiBadge({ meta }: { meta: Pick<AiMeta, "source" | "latencyMs" | "model"> & { task?: string } }) {
  const title =
    meta.source === "on_device"
      ? "Ran locally with Gemini Nano in Chrome. Nothing was sent to a server."
      : meta.source === "in_cloud"
        ? `Ran in the cloud via Firebase AI Logic (${meta.model}).`
        : "The SDK did not report where this ran.";
  return (
    <span className={`ai-badge ai-badge--${meta.source}`} title={title} aria-label={`${LABEL[meta.source]}, ${meta.latencyMs} milliseconds`}>
      <span className="ai-badge__dot" aria-hidden />
      {LABEL[meta.source]}
      <span className="ai-badge__sep" aria-hidden>·</span>
      {formatMs(meta.latencyMs)}
    </span>
  );
}

function formatMs(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}
