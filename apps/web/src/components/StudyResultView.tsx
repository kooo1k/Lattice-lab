'use client';

// Renders any StudyResult by payload.kind (BL-01). Pane results draw in the stacked chart; this view also gives
// a standalone card for every kind so nothing the API returns is dropped.
import type { LensPayload, OverlayPayload, Provenance, Stat, StudyResult, TestPayload } from '@contracts';
import dynamic from 'next/dynamic';
import { useMemo } from 'react';
import { buildChartModel } from '@/lib/chartModel';
import { fmtNum, fmtP, statParts, verdictInfo } from '@/lib/format';
import { SOURCE_LABEL } from '@/lib/provenance';
import { describeLens, isLens, isOverlay, isPane, isTest } from '@/lib/registry';
import { formatClock, formatDay } from '@/lib/time';

const StackedChart = dynamic(() => import('./StackedChart').then((m) => m.StackedChart), {
  ssr: false,
  loading: () => <div className="chart-loading">Loading chart…</div>,
});

export function VerdictBadge({ verdict }: { verdict?: string | null }) {
  const v = verdictInfo(verdict);
  if (!v) return null;
  return <span className={`verdict tone-${v.tone}`}>{v.label}</span>;
}

export function StatList({ stats }: { stats: Stat[] }) {
  if (!stats.length) return null;
  return (
    <ul className="stats mono">
      {stats.map((s) => {
        const p = statParts(s);
        return (
          <li key={s.name}>
            <span className="muted">{p.name}</span> <span>{p.value}</span>
            {p.ci && <span className="muted"> {p.ci}</span>}
            {p.p && <span className="muted"> · p {p.p}</span>}
            {p.q && <span className="muted"> · q {p.q}</span>}
          </li>
        );
      })}
    </ul>
  );
}

export function ProvenanceLine({ provenance }: { provenance: Provenance[] }) {
  if (!provenance.length) return <div className="prov missing">No provenance returned</div>;
  return (
    <div className="prov mono">
      {provenance.map((p, i) => (
        <span key={i} title={`fetched ${p.fetchedAt} · as of ${p.asOf}${p.cleaning.length ? ` · ${p.cleaning.length} cleaning steps` : ''}`}>
          {p.source === 'coingecko' ? 'Data by CoinGecko API' : (SOURCE_LABEL[p.source] ?? p.source)} · {p.endpoint} · {formatClock(p.asOf)}
          {p.sample && <span className="tag-sample">sample</span>}
        </span>
      ))}
    </div>
  );
}

function OverlayBody({ payload }: { payload: OverlayPayload }) {
  return (
    <ul className="overlay-list mono">
      {payload.shading?.map((s, i) => (
        <li key={`s${i}`}>
          <span className={`swatch regime-${s.state}`} aria-hidden="true" />
          {s.state} {formatDay(s.from, false)} → {formatDay(s.to, false)}
          {s.probability != null && <span className="muted"> · p(state) {fmtNum(s.probability, 2)}</span>}
        </li>
      ))}
      {payload.markers?.map((m, i) => (
        <li key={`m${i}`}>
          <span className={`swatch marker-${m.kind}`} aria-hidden="true" />
          {m.label} <span className="muted">· {m.kind} · {formatDay(m.t)}</span>
        </li>
      ))}
      {payload.lines?.map((l) => (
        <li key={`l${l.name}`}>
          <span className="swatch marker-compare" aria-hidden="true" />
          {l.name} <span className="muted">· compared series, right axis</span>
        </li>
      ))}
    </ul>
  );
}

function LensBody({ payload }: { payload: LensPayload }) {
  const d = payload.data ?? {};
  if (payload.lens === 'table') {
    const columns = (d.columns as string[] | undefined) ?? [];
    const rows = (d.rows as (string | number | null)[][] | undefined) ?? [];
    return (
      <div className="table-wrap">
        <table className="mono">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c == null ? '—' : typeof c === 'number' ? fmtNum(c) : c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  const fits =
    payload.lens === 'scatter'
      ? ((d.fits as { group: string; slope: number; intercept: number; ci?: [number, number] | null }[] | undefined) ?? [])
      : [];
  return (
    <div className="lens-body">
      <div className="mono muted">
        {payload.lens} · {describeLens(payload)}
      </div>
      {fits.length > 0 && (
        <ul className="stats mono">
          {fits.map((f) => (
            <li key={f.group}>
              <span className="muted">{f.group} slope</span> {fmtNum(f.slope)}
              {f.ci && (
                <span className="muted">
                  {' '}
                  [{fmtNum(f.ci[0])}, {fmtNum(f.ci[1])}]
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="hint">The interactive chart for this lens comes with the lens panel (BL-07).</div>
    </div>
  );
}

/** One row of the Tests table. */
export function TestRow({ result }: { result: StudyResult & { payload: TestPayload } }) {
  const p = result.payload;
  return (
    <div className="test-row mono" role="row">
      <span role="cell">{result.studyId}</span>
      <span role="cell" className="sans muted">
        {p.question}
        {p.note && <span className="note"> · {p.note}</span>}
      </span>
      <span role="cell">
        {p.statistic.name} {fmtNum(p.statistic.value)}
      </span>
      <span role="cell">
        {p.p != null ? `p ${fmtP(p.p)}` : ''}
        {p.p != null && p.q != null ? ' · ' : ''}
        {p.q != null ? `q ${fmtP(p.q)}` : ''}
        {p.p == null && p.q == null ? '—' : ''}
      </span>
      <span role="cell" className="right">
        <VerdictBadge verdict={p.verdict} />
      </span>
    </div>
  );
}

function PaneBody({ result }: { result: StudyResult }) {
  const model = useMemo(
    () => (isPane(result) ? buildChartModel([{ id: result.studyId, studyId: result.studyId, payload: result.payload }]) : []),
    [result],
  );
  return <StackedChart panes={model} height={180} />;
}

/** Standalone card for any StudyResult. */
export function StudyResultView({ result, name }: { result: StudyResult; name?: string }) {
  const p = result.payload;
  const title =
    isPane(result) ? result.payload.title : isLens(result) ? result.payload.title : isTest(result) ? result.payload.question : (name ?? result.studyId);
  return (
    <article className="result-card" data-kind={p.kind}>
      <header>
        <span className="kind-tag" data-kind={p.kind}>
          {p.kind}
        </span>
        <h3>{title}</h3>
        <VerdictBadge verdict={result.verdict ?? (isTest(result) ? result.payload.verdict : null)} />
      </header>
      {isPane(result) && <PaneBody result={result} />}
      {isOverlay(result) && <OverlayBody payload={result.payload} />}
      {isLens(result) && <LensBody payload={result.payload} />}
      {isTest(result) && (
        <div className="mono">
          {result.payload.statistic.name} {fmtNum(result.payload.statistic.value)}
          {result.payload.p != null && ` · p ${fmtP(result.payload.p)}`}
          {result.payload.q != null && ` · q ${fmtP(result.payload.q)}`}
        </div>
      )}
      {!isPane(result) && !isOverlay(result) && !isLens(result) && !isTest(result) && (
        <div className="error">Unknown payload kind: {String((p as { kind?: unknown }).kind)}</div>
      )}
      <StatList stats={result.stats} />
      <div className="muted small">
        {formatDay(result.range.from)} → {formatDay(result.range.to)} · {result.method.model} v{result.method.version}
      </div>
      <ProvenanceLine provenance={result.provenance} />
    </article>
  );
}
