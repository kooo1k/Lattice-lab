'use client';

import { studyDisplayName } from '@/lib/studyNames';

// Lens panel (BL-07): one tab per lens study in the workspace; each recomputes on the selected range.
import type { StudyResult } from '@contracts';
import { formatDay } from '@/lib/time';
import { useState } from 'react';
import { AssumptionWarnings } from './MacroStudies';
import { hasLensView, StudyLensView } from './RiskStudies';
import { LensPlot } from './LensPlot';
import { NumberView } from './NumberView';
import { State } from './State';
import { ProvenanceLine, StatList, VerdictBadge } from './StudyResultView';

export type LensRun = { status: 'loading' } | { status: 'ok'; result: StudyResult } | { status: 'error'; error: string };

export interface LensTab {
  key: string;
  name: string;
  run: LensRun;
}

export function LensPanel({
  tabs,
  active,
  onTab,
  onAdd,
  onInspect,
  onRetry,
  selected,
}: {
  tabs: LensTab[];
  active: string | null;
  onTab: (key: string) => void;
  onAdd: () => void;
  onInspect?: (key: string) => void;
  onRetry?: (key: string) => void;
  /** True when a range is selected on the chart. */
  selected: boolean;
}) {
  const tab = tabs.find((t) => t.key === active) ?? tabs[0];
  return (
    <aside className="lens" aria-label="Lens">
      <div className="lens-tabs">
        <div role="tablist" aria-label="Lenses" className="lens-tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`lens-tab-${t.key}`}
            aria-selected={t.key === tab?.key}
            aria-controls="lens-tabpanel"
            className="tab"
            onClick={() => onTab(t.key)}
          >
            {t.name}
            {t.run.status === 'loading' && <span className="tab-dot" aria-label="running" />}
            {t.run.status === 'error' && <span className="tab-dot is-error" aria-label="error" />}
          </button>
        ))}
        </div>
        <button type="button" className="tab tab-add" onClick={onAdd} aria-label="Add a lens" title="Add a lens">
          +
        </button>
      </div>
      <div id="lens-tabpanel" role="tabpanel" aria-labelledby={tab ? `lens-tab-${tab.key}` : undefined} className="lens-body-wrap">
        {!tab && (
          <State kind="empty" title="No lens yet" action={{ label: '＋ Add a lens', onClick: onAdd }}>
            Lenses show a view of the selected range: scatter, distribution, 3D surface, eigenvalues, heatmap.
          </State>
        )}
        {tab?.run.status === 'loading' && <State kind="loading" title={`Computing ${tab.name}${selected ? ' on the selected range' : ''}…`} />}
        {tab?.run.status === 'error' && <LensError message={tab.run.error} name={tab.name} onRetry={onRetry ? () => onRetry(tab.key) : undefined} />}
        {tab?.run.status === 'ok' && <LensResult result={tab.run.result} selected={selected} onInspect={onInspect ? () => onInspect(tab.key) : undefined} />}
      </div>
    </aside>
  );
}

function LensError({ message, name, onRetry }: { message: string; name: string; onRetry?: () => void }) {
  const insufficient = message.includes('insufficient_data');
  return (
    <State
      kind="error"
      title={insufficient ? 'Not enough data in this range' : `${name} could not be computed`}
      error={message}
      action={onRetry && !insufficient ? { label: 'Retry', onClick: onRetry } : undefined}
    />
  );
}

function LensResult({ result, selected, onInspect }: { result: StudyResult; selected: boolean; onInspect?: () => void }) {
  // VW-06: the same result as stat tiles. Kept per lens panel, so it holds while switching tabs.
  const [view, setView] = useState<'chart' | 'numbers'>('chart');
  if (result.payload.kind !== 'lens') return <div className="lens-error">This study returned a {result.payload.kind}, not a lens.</div>;
  const p = result.payload;
  return (
    <div className="lens-result">
      <div className="lens-title">
        <h3>{studyDisplayName(result.studyId, p.title)}</h3>
        <VerdictBadge verdict={result.verdict} />
        {onInspect && (
          <button type="button" className="btn-mini insp-open" onClick={onInspect} title="Inspect: Glance, Explain, Prove">
            Inspect
          </button>
        )}
      </div>
      <div className="mono muted small">
        {selected ? 'selected range' : 'full window'} · computed on {formatDay(result.range.from, false)} → {formatDay(result.range.to)}
      </div>
      <AssumptionWarnings result={result} />
      <div className="seg" role="group" aria-label="View">
        {(['chart', 'numbers'] as const).map((v) => (
          <button key={v} type="button" className="seg-btn" aria-pressed={view === v} onClick={() => setView(v)}>
            {v === 'chart' ? 'Chart' : 'Numbers'}
          </button>
        ))}
      </div>
      {view === 'chart' ? (
        <>
          {hasLensView(result) ? <StudyLensView result={result} /> : <LensPlot payload={p} height={p.lens === 'surface3d' ? 340 : 330} />}
          <StatList stats={result.stats} provenance={result.provenance} />
        </>
      ) : (
        <NumberView stats={result.stats} provenance={result.provenance} />
      )}
      {result.method.assumptions.length > 0 && (
        <ul className="assumptions small">
          {result.method.assumptions.map((a) => (
            <li key={a.name}>
              <span className={a.ok ? 'ok' : 'warn'} aria-label={a.ok ? 'holds' : 'does not hold'}>
                {a.ok ? '✓' : '!'}
              </span>{' '}
              {a.name}: <span className="muted">{a.detail}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="mono dim small">
        {result.method.model} v{result.method.version}
        {result.method.formula ? ` · ${result.method.formula}` : ''}
      </div>
      <ProvenanceLine provenance={result.provenance} />
    </div>
  );
}
