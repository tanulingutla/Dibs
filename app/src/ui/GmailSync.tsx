import { useEffect, useRef, useState } from "react";
import { STATUS_LABEL, type Application, type EmailLabel } from "@earlybird/shared";
import { lastSyncAt, syncGmail, type SyncResult } from "../gmail/sync";
import { addApplication } from "../data/applications";
import { IS_EXTENSION } from "../config";
import { AiBadge } from "./AiBadge";
import { Card, ErrorNote, Spinner } from "./common";

const LABEL_TEXT: Record<EmailLabel, string> = {
  applied: "Application received",
  rejection: "Rejection",
  interview: "Interview",
  assessment: "Assessment",
  offer: "Offer",
  other: "Not an application update",
};

const AUTO_SYNC_MS = 30 * 60_000;

export function GmailSync({ apps }: { apps: Application[] }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SyncResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [last, setLast] = useState<number | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const autoTried = useRef(false);

  useEffect(() => {
    if (!IS_EXTENSION) return;
    lastSyncAt()
      .then((t) => {
        setLast(t);
        // Quiet auto-sync when the panel opens, only if Gmail was connected before (non-interactive token).
        if (!autoTried.current && t && Date.now() - t > AUTO_SYNC_MS && apps.length) {
          autoTried.current = true;
          run(false);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apps.length]);

  async function run(interactive: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await syncGmail(apps, { interactive });
      setResult(r);
      setLast(Date.now());
    } catch (e) {
      if (interactive) setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (!IS_EXTENSION)
    return (
      <Card title="Gmail updates">
        <p className="small muted">
          Install the Earlybird Chrome extension to auto-update statuses from your inbox. Emails are read and classified on your device by
          Gemini Nano; they never reach our servers.
        </p>
      </Card>
    );

  const relevant = result?.items.filter((i) => i.label !== "other") ?? [];

  return (
    <Card
      title="Gmail updates"
      aside={
        <button className="btn btn--sm" onClick={() => run(true)} disabled={busy}>
          {busy ? <Spinner label="Syncing" /> : "✉"} {last ? "Sync" : "Connect Gmail"}
        </button>
      }
    >
      <p className="small muted">
        Reads application emails (read-only) and classifies them <strong>on this device</strong>: rejection, interview, assessment, offer.
        Email text never leaves your computer; only the status change is saved.
        {last && ` Last sync ${new Date(last).toLocaleString()}.`}
      </p>
      {error ? <ErrorNote error={error} /> : null}
      {result && (
        <>
          <p className="small" role="status">
            Checked {result.scanned} new email{result.scanned === 1 ? "" : "s"} · {result.updated} card{result.updated === 1 ? "" : "s"} updated ·{" "}
            {result.usedNano ? "classified by Gemini Nano on-device" : result.scanned ? "classified by on-device rules (Nano unavailable)" : "nothing new"}
          </p>
          {relevant.length > 0 && (
            <ul className="mail-list">
              {relevant.map((i) => (
                <li key={i.messageId} className="mail">
                  <div className="mail__top">
                    <span className={`chip mail__label mail__label--${i.label}`}>{LABEL_TEXT[i.label]}</span>
                    {i.meta ? <AiBadge meta={i.meta} /> : <span className="ai-badge ai-badge--on_device">On-device rules</span>}
                  </div>
                  <div className="mail__subject">{i.subject}</div>
                  <div className="small muted">
                    {i.from.replace(/<.*>/, "").trim()} · {new Date(i.date).toLocaleDateString()}
                  </div>
                  {i.app ? (
                    <div className="small">
                      {i.changed ? "→ Moved" : "Matched"} <strong>{i.app.title}</strong> at {i.app.company}
                      {i.changed ? ` to ${STATUS_LABEL[i.app.status]}` : " (already up to date)"}
                    </div>
                  ) : i.suggestion ? (
                    <div className="row row--tight small">
                      <span className="muted">No matching card.</span>
                      {added.has(i.messageId) ? (
                        <span className="ok-text">✓ Added</span>
                      ) : (
                        <button
                          className="btn btn--sm"
                          onClick={async () => {
                            const status = i.label === "rejection" ? "rejected" : i.label === "applied" ? "applied" : (i.label as "interview" | "assessment" | "offer");
                            await addApplication({ company: i.suggestion!.company, title: "Unknown role (from email)", status, appliedAt: i.date });
                            setAdded(new Set([...added, i.messageId]));
                          }}
                        >
                          Add “{i.suggestion.company}” to tracker
                        </button>
                      )}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
