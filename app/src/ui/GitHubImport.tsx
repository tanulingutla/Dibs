import { useState } from "react";
import { listRepos, repoToRecord, type GitHubRepo } from "../data/importers";
import { saveRecord, useVault } from "../data/vault";
import { Card, ErrorNote, Spinner } from "./common";

/**
 * Import public GitHub repos as Vault projects. Uses only facts from GitHub (languages, topics,
 * description, README sentences copied verbatim), so the resume can't claim more than the repo shows.
 */
export function GitHubImport({ onDone }: { onDone: () => void }) {
  const vault = useVault();
  const [user, setUser] = useState("");
  const [repos, setRepos] = useState<(GitHubRepo & { pick: boolean })[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<number | null>(null);

  const imported = new Set(vault.items.flatMap((r) => r.links.map((l) => l.toLowerCase())));

  async function find() {
    setBusy("Loading repos");
    setError(null);
    setDone(null);
    try {
      const list = await listRepos(user);
      if (!list.length) throw new Error("No public repositories (excluding forks) found for that user.");
      setRepos(list.map((r, i) => ({ ...r, pick: i < 6 && !imported.has(r.url.toLowerCase()) })));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  async function importPicked() {
    if (!repos) return;
    const picked = repos.filter((r) => r.pick);
    setError(null);
    let n = 0;
    try {
      for (const r of picked) {
        setBusy(`Importing ${r.name} (${n + 1}/${picked.length})`);
        await saveRecord(await repoToRecord(r));
        n++;
      }
      setDone(n);
      setRepos(null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card title="Import projects from GitHub">
      {!repos ? (
        <>
          <p className="muted small">
            Each repo becomes a project with its languages, topics, description and README sentences, copied as-is. Review and edit
            them in the Vault afterwards.
          </p>
          <div className="row">
            <input
              className="input"
              placeholder="GitHub username"
              value={user}
              onChange={(e) => setUser(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && user.trim() && find()}
              aria-label="GitHub username"
              style={{ maxWidth: 260 }}
            />
            <button className="btn btn--primary btn--sm" onClick={find} disabled={!!busy || !user.trim()}>
              {busy && <Spinner label={busy} />}
              Find repos
            </button>
            <button className="btn btn--ghost btn--sm" onClick={onDone}>
              Close
            </button>
          </div>
          {done !== null && (
            <p className="small ok-text" role="status">
              Imported {done} project{done === 1 ? "" : "s"}. Open each one to add what you built and the results.
            </p>
          )}
        </>
      ) : (
        <>
          <p className="muted small">Pick the repos that show your best work (most recently updated first).</p>
          <ul className="import-list">
            {repos.map((r, i) => {
              const already = imported.has(r.url.toLowerCase());
              return (
                <li key={r.fullName}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={r.pick}
                      disabled={already}
                      onChange={(e) => setRepos(repos.map((x, j) => (j === i ? { ...x, pick: e.target.checked } : x)))}
                    />
                    <span className="check__text">
                      <strong>{r.name}</strong>
                      {r.language && <span className="chip chip--quiet"> {r.language}</span>}
                      {r.stars > 0 && <span className="small muted"> · ★ {r.stars}</span>}
                      {already && <span className="small muted"> · already in Vault</span>}
                      {r.description && <span className="small muted"> · {r.description}</span>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <div className="row">
            <button className="btn btn--primary btn--sm" onClick={importPicked} disabled={!!busy || !repos.some((r) => r.pick)}>
              {busy && <Spinner label={busy} />}
              {busy ?? `Import ${repos.filter((r) => r.pick).length}`}
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => setRepos(null)} disabled={!!busy}>
              Back
            </button>
          </div>
        </>
      )}
      {error ? <ErrorNote error={error} /> : null}
    </Card>
  );
}
