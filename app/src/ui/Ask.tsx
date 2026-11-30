import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ChatSession } from "firebase/ai";
import { ask, startChat, type ConfirmRequest, type TurnResult } from "../ai/chat";
import { usePrivateMode } from "../ai/privacy";
import { AiBadge } from "./AiBadge";
import { Card, ErrorNote, Spinner } from "./common";
import { useNav } from "./nav";

const SUGGESTIONS = ["Which roles fit me best right now?", "Who hasn't replied in two weeks?", "What skills am I missing most often?", "How fast am I applying after jobs are posted?"];

const TOOL_LABEL: Record<string, string> = {
  getApplications: "read tracker",
  getNewJobs: "read radar jobs",
  getJobFit: "compare jobs with your Experience",
  getGaps: "read gap reports",
  getStats: "read stats",
  updateStatus: "update status",
};

interface Msg {
  role: "user" | "model";
  text: string;
  turn?: TurnResult;
}

export function Ask() {
  const [privateMode] = usePrivateMode();
  const { go } = useNav();
  const chat = useRef<ChatSession | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<(ConfirmRequest & { resolve: (ok: boolean) => void }) | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Braces matter: newer Chrome returns a Promise from scrollIntoView, which React would treat as a cleanup.
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs, pending]);

  if (privateMode)
    return (
      <Card title="Ask your job search">
        <p className="muted">
          Private mode is on, so Ask is off. It uses Gemini <strong>function calling</strong>, which only runs in the cloud (Gemini Nano
          on-device doesn't support tools). Every other feature keeps working on-device.
        </p>
        <button className="btn btn--sm" onClick={() => go("settings")}>
          Open settings
        </button>
      </Card>
    );

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput("");
    setError(null);
    setBusy(true);
    setMsgs((m) => [...m, { role: "user", text: q }]);
    try {
      chat.current ??= startChat();
      const turn = await ask(chat.current, q, (r) => new Promise((resolve) => setPending({ ...r, resolve })));
      setMsgs((m) => [...m, { role: "model", text: turn.text, turn }]);
    } catch (e) {
      setError(e);
      chat.current = null; // start fresh after an error
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    send(input);
  }

  return (
    <div className="chat">
      <Card title="Ask your job search">
        <p className="small muted">
          Gemini answers by calling tools over <em>your</em> applications, jobs and Experience, and shows which ones it used. Runs in the cloud
          (tools aren't supported on-device); only tool results are sent, never email content. Status changes ask you first.
        </p>
        {msgs.length === 0 && (
          <div className="chips">
            {SUGGESTIONS.map((s) => (
              <button key={s} className="chip chip--btn" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
      </Card>

      <div className="chat__log" aria-live="polite">
        {msgs.map((m, i) => (
          <div key={i} className={`msg msg--${m.role}`}>
            <div className="msg__bubble">
              <RichText text={m.text} />
            </div>
            {m.turn && (
              <div className="msg__meta">
                <AiBadge meta={{ source: "in_cloud", latencyMs: m.turn.latencyMs, model: m.turn.model }} />
                {m.turn.toolCalls.length > 0 && <span className="small muted">used: {[...new Set(m.turn.toolCalls.map((t) => TOOL_LABEL[t.name] ?? t.name))].join(", ")}</span>}
              </div>
            )}
          </div>
        ))}
        {pending && (
          <div className="confirm-card" role="alertdialog" aria-label={pending.title}>
            <strong>{pending.title}</strong>
            <span className="small">{pending.detail}</span>
            <div className="row row--tight">
              <button className="btn btn--primary btn--sm" onClick={() => pending.resolve(true)}>
                Confirm
              </button>
              <button className="btn btn--ghost btn--sm" onClick={() => pending.resolve(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {busy && !pending && (
          <div className="msg msg--model">
            <div className="msg__bubble">
              <Spinner label="Thinking" /> <span className="muted">Looking at your data…</span>
            </div>
          </div>
        )}
        {error ? <ErrorNote error={error} /> : null}
        <div ref={end} />
      </div>

      <form className="chat__input" onSubmit={onSubmit}>
        <input className="input" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Which Waymo roles fit me?" disabled={busy} aria-label="Ask a question" />
        <button className="btn btn--primary" disabled={busy || !input.trim()}>
          Ask
        </button>
      </form>
    </div>
  );
}

/** Minimal, safe formatting: paragraphs, "- " bullets, **bold**, and https links. No HTML injection. */
function RichText({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <>
      {blocks.map((b, i) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^\s*([-*•]|\d+\.)\s+/.test(l)))
          return (
            <ul key={i}>
              {lines.map((l, j) => (
                <li key={j}>
                  <Inline s={l.replace(/^\s*([-*•]|\d+\.)\s+/, "")} />
                </li>
              ))}
            </ul>
          );
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <span key={j}>
                <Inline s={l} />
                {j < lines.length - 1 && <br />}
              </span>
            ))}
          </p>
        );
      })}
    </>
  );
}

function Inline({ s }: { s: string }) {
  const parts = s.split(/(\*\*[^*]+\*\*|https?:\/\/[^\s)]+)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") ? (
          <strong key={i}>{p.slice(2, -2)}</strong>
        ) : /^https?:\/\//.test(p) ? (
          <a key={i} className="link" href={p} target="_blank" rel="noreferrer">
            {new URL(p).host}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}
