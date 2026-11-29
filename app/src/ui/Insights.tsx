import { useMemo, useState } from "react";
import { computeMetrics, daysSince, STATUS_LABEL, type Metrics } from "@earlybird/shared";
import { useApplications } from "../data/applications";
import { Card, Empty, ErrorNote, Spinner } from "./common";
import { useNav } from "./nav";

const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
const fmtMinutes = (m: number | null) => (m === null ? "–" : m < 90 ? `${Math.round(m)} min` : m < 2880 ? `${(m / 60).toFixed(1)} h` : `${Math.round(m / 1440)} d`);

export function Insights() {
  const { items, loading, error } = useApplications();
  const metrics = useMemo(() => computeMetrics(items, Date.now()), [items]);
  const { go } = useNav();

  if (error) return <ErrorNote error={error} />;
  if (loading)
    return (
      <div className="center center--short">
        <Spinner label="Loading insights" />
      </div>
    );
  if (!items.length)
    return (
      <Empty title="No data yet" action={<button className="btn btn--primary" onClick={() => go("tracker")}>Open tracker</button>}>
        Track a few applications and your funnel, response rate and speed-to-apply show up here.
      </Empty>
    );

  return (
    <>
      <div className="tiles">
        <Tile label="Applied" value={String(metrics.applied)} sub={`${metrics.total} tracked`} />
        <Tile label="Response rate" value={pct(metrics.responseRate)} sub={`${metrics.responded} of ${metrics.applied} replied`} />
        <Tile
          label="Time to response"
          value={metrics.medianDaysToResponse === null ? "–" : `${metrics.medianDaysToResponse.toFixed(1)} d`}
          sub="median, first reply"
        />
        <Tile
          label="Speed to apply"
          value={fmtMinutes(metrics.speed.medianMinutes)}
          sub={
            metrics.speed.sample
              ? `median after posting · ${metrics.speed.within60}/${metrics.speed.sample} within 60 min`
              : "apply from the Radar to measure"
          }
        />
      </div>

      <div className="insights-grid">
      <Card title="Funnel">
        <Funnel m={metrics} />
      </Card>

      <Card title="Applications per week">
        <Weekly m={metrics} />
      </Card>

      <Card title={`No reply in 14+ days (${metrics.stale.length})`}>
        {metrics.stale.length === 0 ? (
          <p className="small muted">Nothing stale. Every application from the last two weeks is still fresh or has a reply.</p>
        ) : (
          <ul className="plain-list stale-list">
            {metrics.stale.map((a) => (
              <li key={a.id}>
                <strong>{a.title}</strong> · {a.company} <span className="muted">· applied {daysSince(a.appliedAt, Date.now())}d ago</span>
                {a.url && (
                  <>
                    {" "}
                    <a className="link small" href={a.url} target="_blank" rel="noreferrer">
                      posting ↗
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {metrics.stale.length > 0 && <p className="small muted">A short follow-up to the recruiter, or marking it Rejected, keeps your numbers honest.</p>}
      </Card>

      </div>
      <Card title="By company">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Company</th>
                <th scope="col" className="num">Applied</th>
                <th scope="col" className="num">Replies</th>
                <th scope="col" className="num">Interviews</th>
                <th scope="col" className="num">Offers</th>
                <th scope="col" className="num">Rejected</th>
              </tr>
            </thead>
            <tbody>
              {metrics.perCompany.map((r) => (
                <tr key={r.company}>
                  <th scope="row">{r.company}</th>
                  <td className="num">{r.applied}</td>
                  <td className="num">{r.responses}</td>
                  <td className="num">{r.interviews}</td>
                  <td className="num">{r.offers}</td>
                  <td className="num">{r.rejections}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="tile">
      <span className="tile__label">{label}</span>
      <span className="tile__value">{value}</span>
      <span className="tile__sub">{sub}</span>
    </div>
  );
}

/** Horizontal bars, one hue (magnitude). Each bar is direct-labeled with its count and conversion. */
function Funnel({ m }: { m: Metrics }) {
  const max = Math.max(1, ...m.funnel.map((f) => f.count));
  return (
    <>
      <ul className="funnel" aria-label="Application funnel">
        {m.funnel.map((f, i) => {
          const prev = i === 0 ? null : m.funnel[i - 1].count;
          const conv = prev ? f.count / prev : null;
          return (
            <li key={f.stage} className="funnel__row" title={`${STATUS_LABEL[f.stage]}: ${f.count}${conv !== null ? ` (${pct(conv)} of previous stage)` : ""}`}>
              <span className="funnel__label">{STATUS_LABEL[f.stage]}</span>
              <span className="funnel__track">
                <span className="funnel__bar" style={{ width: `${Math.max(f.count ? 2 : 0, (f.count / max) * 100)}%` }} />
              </span>
              <span className="funnel__value">
                {f.count}
                {conv !== null && <span className="muted"> · {pct(conv)}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="small muted">{m.rejected} rejected so far. Percentages are conversion from the stage above.</p>
    </>
  );
}

/** Vertical bars by week with a hover tooltip per bar. */
function Weekly({ m }: { m: Metrics }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...m.weekly.map((w) => w.applied));
  const H = 120;
  const fmt = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <div className="weekly">
      <div className="weekly__plot" style={{ height: H }} onMouseLeave={() => setHover(null)}>
        <div className="weekly__grid" aria-hidden>
          <span style={{ bottom: H - 1 }}>{max}</span>
          <span style={{ bottom: 0 }}>0</span>
        </div>
        {m.weekly.map((w, i) => (
          <button
            key={w.weekStart}
            className="weekly__col"
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            aria-label={`Week of ${fmt(w.weekStart)}: ${w.applied} applications`}
          >
            <span className="weekly__bar" style={{ height: `${(w.applied / max) * 100}%` }} />
            {hover === i && (
              <span className="tooltip" role="tooltip">
                <strong>{w.applied}</strong> applied
                <br />
                <span className="muted">week of {fmt(w.weekStart)}</span>
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="weekly__axis" aria-hidden>
        <span>{fmt(m.weekly[0].weekStart)}</span>
        <span>this week</span>
      </div>
      <details className="small">
        <summary className="muted">Table view</summary>
        <div className="table-wrap">
        <table className="table">
          <tbody>
            {m.weekly.map((w) => (
              <tr key={w.weekStart}>
                <th scope="row">Week of {fmt(w.weekStart)}</th>
                <td className="num">{w.applied}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </details>
    </div>
  );
}
