'use client';

// Renders any StudyResult by payload.kind (BL-01). Pane results draw in the stacked chart; this view also gives
// a standalone card for every kind so nothing the API returns is dropped.
import { feedLabel } from '@/lib/provenance';
import type { LensPayload, OverlayPayload, Provenance, Stat, StudyResult, TestPayload } from '@contracts';
import dynamic from 'next/dynamic';
import { useMemo } from 'react';
import { buildChartModel } from '@/lib/chartModel';
import { fmtNum, fmtP, statParts, verdictInfo } from '@/lib/format';
import { freshness, groupCadence, provenanceTitle, sourceLabel, worstFreshness, type Cadence } from '@/lib/freshness';
import { LensPlot } from './LensPlot';
import { isLens, isOverlay, isPane, isTest } from '@/lib/registry';
import { formatDay } from '@/lib/time';
import { studyDisplayName } from '@/lib/studyNames';

import { AssumptionWarnings } from './MacroStudies';
import { Terms } from './Term';
import { useSnapshotMode } from './SnapshotStamp';
const StackedChart = dynamic(() => import('./StackedChart').then((m) => m.StackedChart), {
  ssr: false,
  loading: () => <div className="chart-loading">Loading chart…</div>,
});

export function VerdictBadge({ verdict }: { verdict?: string | null }) {
  const v = verdictInfo(verdict);
  if (!v) return null;
  return <span className={`verdict tone-${v.tone}`}>{v.label}</span>;
}

export function StatList({ stats, provenance }: { stats: Stat[]; provenance?: Provenance[] }) {
  if (!stats.length) return null;
  const title = provenance ? provenanceTitle(provenance) : undefined;
  return (
    <ul className="stats mono">
      {stats.map((s) => {
        const p = statParts(s);
        return (
          <li key={s.name} title={title}>
            <span className="muted">
              <Terms text={p.name} />
            </span>{' '}
            <span>{p.value}</span>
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
  const snapshot = useSnapshotMode();
  if (!provenance.length) return <div className="prov missing">No provenance returned</div>;
  const group = groupCadence(provenance);
  return (
    <div className="prov mono">
      {provenance.map((p, i) => {
        const f = freshness(p, group);
        return (
          <span key={i} title={provenanceTitle([p], group)}>
            {sourceLabel(p.source)} · {feedLabel(p)} · as of {formatDay(p.asOf, false)}
            {f.status !== 'unjudged' && <span className="dim"> · {f.age}</span>}
            {!snapshot && f.status === 'stale' && (
              <span className="stale-tag" title={f.reason}>
                stale
              </span>
            )}
            {p.sample && <span className="tag-sample">sample</span>}
          </span>
        );
      })}
    </div>
  );
}

/** TR-02: "stale" next to a value whose inputs are older than their rhythm allows. */
export function StaleTag({ provenance, cadence }: { provenance: readonly Provenance[]; cadence?: Cadence }) {
  const snapshot = useSnapshotMode();
  const f = worstFreshness(provenance, cadence);
  if (snapshot || f?.status !== 'stale') return null;
  return (
    <span className="stale-tag" title={f.reason}>
      stale
    </span>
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
  return <LensPlot payload={payload} height={220} />;
}

/** One row of the Tests table. */
/**
 * One test per line (v2): the plain name, the question cut to one line, the statistic, p / q and the verdict.
 * The whole text is in the Inspector, which a click on the row opens.
 */
export function TestRow({ result, label, onInspect }: { result: StudyResult & { payload: TestPayload }; label?: string; onInspect?: () => void }) {
  const p = result.payload;
  const title = provenanceTitle(result.provenance);
  const full = `${p.question}${p.note ? ` · ${p.note}` : ''}`;
  return (
    <div
      className={`test-row${onInspect ? ' is-link' : ''}`}
      role="row"
      onClick={onInspect ? (e) => !(e.target as HTMLElement).closest('button') && onInspect() : undefined}
    >
      <span role="cell" className="test-name" title={label ?? result.studyId}>
        {label ?? result.studyId}
        <AssumptionWarnings result={result} compact />
      </span>
      <span role="cell" className="muted test-q" title={`${full}\n(open in the Inspector for the whole text)`}>
        {p.question}
        {p.note && <span className="note"> · {p.note}</span>}
      </span>
      <span role="cell" title={title}>
        {p.statistic.name} {fmtNum(p.statistic.value)}
        <StaleTag provenance={result.provenance} />
      </span>
      <span role="cell" title={title}>
        {p.p != null ? `p ${fmtP(p.p)}` : ''}
        {p.p != null && p.q != null ? ' · ' : ''}
        {p.q != null ? `q ${fmtP(p.q)}` : ''}
        {p.p == null && p.q == null ? '—' : ''}
      </span>
      <span role="cell" className="right">
        <VerdictBadge verdict={p.verdict} />
        {onInspect && (
          <button type="button" className="btn-mini insp-open" onClick={onInspect} aria-label={`Inspect ${result.studyId}`} title="Inspect: Glance, Explain, Prove">
            Inspect
          </button>
        )}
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
        <h3>{studyDisplayName(result.studyId, title)}</h3>
        <VerdictBadge verdict={result.verdict ?? (isTest(result) ? result.payload.verdict : null)} />
      </header>
      <AssumptionWarnings result={result} />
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
      <StatList stats={result.stats} provenance={result.provenance} />
      <div className="muted small">
        {formatDay(result.range.from)} → {formatDay(result.range.to)} · {result.method.model} v{result.method.version}
      </div>
      <ProvenanceLine provenance={result.provenance} />
    </article>
  );
}
