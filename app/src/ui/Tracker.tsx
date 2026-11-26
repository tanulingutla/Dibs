import { useMemo, useState, type FormEvent } from "react";
import {
  countByStatus,
  daysSince,
  guessFromTab,
  hasApplied,
  isStale,
  STALE_DAYS,
  STATUSES,
  STATUS_LABEL,
  type Application,
  type Status,
} from "@earlybird/shared";
import {
  addApplication,
  deleteApplication,
  setStatus,
  updateApplication,
  useApplications,
} from "../data/applications";
import { IS_EXTENSION } from "../config";
import { Card, Empty, ErrorNote, Spinner } from "./common";

type Filter = "all" | "stale" | Status;

export function Tracker() {
  const { items, loading, error } = useApplications();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const now = Date.now();

  const counts = useMemo(() => countByStatus(items), [items]);
  const staleCount = useMemo(() => items.filter((a) => isStale(a, now)).length, [items, now]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((a) => {
      if (filter === "stale" ? !isStale(a, now) : filter !== "all" && a.status !== filter) return false;
      return !q || `${a.company} ${a.title} ${a.location}`.toLowerCase().includes(q);
    });
  }, [items, filter, search, now]);

  return (
    <>
      <Card
        title="Applications"
        aside={
          !adding && (
            <button className="btn btn--primary btn--sm" onClick={() => setAdding(true)}>
              + Add
            </button>
          )
        }
      >
        <div className="filters" role="group" aria-label="Filter by status">
          <FilterChip active={filter === "all"} onClick={() => setFilter("all")} label="All" count={items.length} />
          {STATUSES.map((s) => (
            <FilterChip key={s} status={s} active={filter === s} onClick={() => setFilter(s)} label={STATUS_LABEL[s]} count={counts[s]} />
          ))}
          {staleCount > 0 && (
            <FilterChip active={filter === "stale"} onClick={() => setFilter("stale")} label={`No reply ${STALE_DAYS}d+`} count={staleCount} warn />
          )}
        </div>
        {items.length > 4 && (
          <input
            className="input"
            type="search"
            placeholder="Search company, role, location"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search applications"
          />
        )}
      </Card>

      {adding && <AddForm onDone={() => setAdding(false)} />}

      {error ? (
        <ErrorNote error={error} />
      ) : loading ? (
        <div className="center center--short">
          <Spinner label="Loading applications" />
        </div>
      ) : items.length === 0 ? (
        !adding && (
          <Empty
            title="Nothing tracked yet"
            action={
              <button className="btn btn--primary" onClick={() => setAdding(true)}>
                Add your first application
              </button>
            }
          >
            Add jobs you've applied to (or plan to). Move them through Applied → Assessment → Interview → Offer as you hear back.
          </Empty>
        )
      ) : visible.length === 0 ? (
        <Empty title="No matches">Try another filter or search.</Empty>
      ) : (
        <ul className="app-list">
          {visible.map((a) => (
            <AppRow key={a.id} app={a} now={now} />
          ))}
        </ul>
      )}
    </>
  );
}

function FilterChip(props: { label: string; count: number; active: boolean; onClick: () => void; status?: Status; warn?: boolean }) {
  return (
    <button
      className={`filter ${props.active ? "filter--active" : ""} ${props.warn ? "filter--warn" : ""}`}
      aria-pressed={props.active}
      onClick={props.onClick}
    >
      {props.status && <span className={`sdot sdot--${props.status}`} aria-hidden />}
      {props.label}
      <span className="filter__count">{props.count}</span>
    </button>
  );
}

function todayInput(t = Date.now()) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Local-date input value -> epoch ms at local noon (avoids timezone off-by-one). */
function fromDateInput(v: string): number | null {
  if (!v) return null;
  const [y, m, d] = v.split("-").map(Number);
  return new Date(y, m - 1, d, 12).getTime();
}

function AddForm({ onDone }: { onDone: () => void }) {
  const [company, setCompany] = useState("");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [location, setLocation] = useState("");
  const [status, setStatusValue] = useState<Status>("applied");
  const [appliedOn, setAppliedOn] = useState(todayInput());
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function fromTab() {
    setError(null);
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.url) throw new Error("Couldn't read the current tab.");
      const g = guessFromTab(tab.url, tab.title ?? "");
      setUrl(tab.url);
      if (g.company) setCompany(g.company);
      if (g.title) setTitle(g.title);
    } catch (e) {
      setError(e);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!company.trim() || !title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      let appliedAt = hasApplied(status) ? fromDateInput(appliedOn) : null;
      // "Today" means now, so time-to-response stays accurate.
      if (appliedOn === todayInput()) appliedAt = hasApplied(status) ? Date.now() : null;
      await addApplication({ company, title, url, location, status, notes, appliedAt, source: url && IS_EXTENSION ? "tab" : "manual" });
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Card title="Add application">
      <form className="form" onSubmit={submit}>
        {IS_EXTENSION && (
          <button type="button" className="btn btn--sm" onClick={fromTab}>
            Use current tab
          </button>
        )}
        <div className="form__grid">
          <label className="field">
            <span>Company *</span>
            <input className="input" value={company} onChange={(e) => setCompany(e.target.value)} required maxLength={120} autoFocus />
          </label>
          <label className="field">
            <span>Role *</span>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} />
          </label>
          <label className="field">
            <span>Status</span>
            <select className="input" value={status} onChange={(e) => setStatusValue(e.target.value as Status)}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          {hasApplied(status) && (
            <label className="field">
              <span>Applied on</span>
              <input className="input" type="date" value={appliedOn} max={todayInput()} onChange={(e) => setAppliedOn(e.target.value)} />
            </label>
          )}
          <label className="field">
            <span>Location</span>
            <input className="input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Remote, NYC…" maxLength={120} />
          </label>
          <label className="field">
            <span>Posting link</span>
            <input className="input" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
          </label>
        </div>
        <label className="field">
          <span>Notes</span>
          <textarea className="input textarea textarea--sm" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Referral, recruiter name, salary range…" maxLength={4000} />
        </label>
        {error ? <ErrorNote error={error} /> : null}
        <div className="row">
          <button type="submit" className="btn btn--primary" disabled={busy || !company.trim() || !title.trim()}>
            {busy && <Spinner label="Saving" />}
            Save
          </button>
          <button type="button" className="btn btn--ghost" onClick={onDone} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </Card>
  );
}

function AppRow({ app, now }: { app: Application; now: number }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const stale = isStale(app, now);

  async function changeStatus(to: Status) {
    setError(null);
    setPending(true);
    try {
      await setStatus(app.id, to, "user");
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
    }
  }

  return (
    <li className={`app ${stale ? "app--stale" : ""}`}>
      <div className="app__main">
        <button className="app__toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="app__title">{app.title}</span>
          <span className="app__company">{app.company}</span>
          <span className="app__meta">
            <Meta app={app} now={now} stale={stale} />
          </span>
        </button>
        <div className="app__status">
          <span className={`sdot sdot--${app.status}`} aria-hidden />
          <select
            className="status-select"
            value={app.status}
            disabled={pending}
            onChange={(e) => changeStatus(e.target.value as Status)}
            aria-label={`Status for ${app.title} at ${app.company}`}
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {error ? <ErrorNote error={error} /> : null}
      {open && <AppDetails app={app} />}
    </li>
  );
}

function Meta({ app, now, stale }: { app: Application; now: number; stale: boolean }) {
  const parts: string[] = [];
  if (app.location) parts.push(app.location);
  const applied = daysSince(app.appliedAt, now);
  if (applied !== null) parts.push(applied === 0 ? "Applied today" : `Applied ${applied}d ago`);
  else parts.push(`Added ${daysSince(app.createdAt, now) || 0}d ago`);
  return (
    <>
      {parts.join(" · ")}
      {stale && <span className="tag tag--warn">No reply in {applied}d</span>}
    </>
  );
}

function AppDetails({ app }: { app: Application }) {
  const [notes, setNotes] = useState(app.notes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function saveNotes() {
    if (notes === app.notes) return;
    setSaving(true);
    try {
      await updateApplication(app.id, { notes });
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!confirm(`Delete "${app.title}" at ${app.company}? This can't be undone.`)) return;
    try {
      await deleteApplication(app.id);
    } catch (e) {
      setError(e);
    }
  }

  return (
    <div className="app__details">
      {app.url && (
        <a className="link" href={app.url} target="_blank" rel="noreferrer">
          Open posting ↗
        </a>
      )}
      <label className="field">
        <span>Notes {saving && <Spinner label="Saving" />}</span>
        <textarea className="input textarea textarea--sm" value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} maxLength={4000} />
      </label>
      <div>
        <span className="skill-list__label">History</span>
        <ol className="timeline">
          {[...app.history].reverse().map((h, i) => (
            <li key={i}>
              <span className={`sdot sdot--${h.status}`} aria-hidden />
              <strong>{STATUS_LABEL[h.status]}</strong>
              <span className="muted">
                {" "}
                · {new Date(h.at).toLocaleDateString()} · {h.by === "user" ? "you" : h.by === "apply" ? "Apply button" : h.by}
                {h.note ? ` · ${h.note}` : ""}
              </span>
            </li>
          ))}
        </ol>
      </div>
      {error ? <ErrorNote error={error} /> : null}
      <div className="row">
        <button className="btn btn--ghost btn--sm btn--danger" onClick={remove}>
          Delete
        </button>
      </div>
    </div>
  );
}
