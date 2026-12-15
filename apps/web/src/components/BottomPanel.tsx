'use client';

// Bottom tabs (BL-08): Tests, Data window (values at the crosshair), Cleaning log (provenance[].cleaning).
import type { ReactNode } from 'react';
import { provenanceTitle } from '@/lib/freshness';
import { StaleTag } from './StudyResultView';
import type { Provenance, StudyResult, TestPayload } from '@contracts';
import { useMemo, useSyncExternalStore } from 'react';
import { CLEANING_LABEL, cleaningLog, dataWindowRows, type HoverStore } from '@/lib/bottomTabs';
import type { ChartPane } from '@/lib/chartModel';
import { fmtNum } from '@/lib/format';
import { feedLabel, plainError, SOURCE_LABEL } from '@/lib/provenance';
import { formatClock, formatDay, type Sec } from '@/lib/time';
import { BOTTOM_TABS, type BottomTab } from '@/lib/workspace';
import { stateHint } from '@/lib/states';
import { RetryButton, State } from './State';
import { TestRow } from './StudyResultView';

const TAB_LABEL: Record<BottomTab, string> = { tests: 'Tests', data: 'Data window', cleaning: 'Cleaning log', screen: 'Pool screen' };

export function BottomPanel({
  tab: tabIn,
  onTab,
  tests,
  testErrors,
  hasTests,
  selected,
  onInspect,
  onRetry,
  labelOf,
  model,
  hover,
  fallbackT,
  cleaning,
  screen,
}: {
  tab: BottomTab;
  onTab: (t: BottomTab) => void;
  tests: (StudyResult & { payload: TestPayload })[];
  testErrors: { key: string; id: string; error: string }[];
  hasTests: boolean;
  selected: boolean;
  onInspect?: (r: StudyResult) => void;
  onRetry?: (key: string) => void;
  /** The plain name of a study, for the tests table. */
  labelOf?: (studyId: string) => string;
  model: ChartPane[];
  hover: HoverStore;
  /** Time the Data window shows when the pointer is off the chart. */
  fallbackT: Sec | null;
  cleaning: { usedBy: string; provenance: Provenance[] }[];
  /** The on-chain pool screen (BL-16), for workspaces that have one. */
  screen?: ReactNode;
}) {
  const log = useMemo(() => cleaningLog(cleaning), [cleaning]);
  const counts: Record<BottomTab, number | null> = { tests: tests.length + testErrors.length, data: null, cleaning: log.rows.length, screen: null };
  const tabs = screen ? (['screen', ...BOTTOM_TABS.filter((t) => t !== 'screen')] as BottomTab[]) : BOTTOM_TABS.filter((t) => t !== 'screen');
  const tab = tabIn === 'screen' && !screen ? 'tests' : tabIn;
  return (
    <section className="bottom" aria-label="Results">
      <div className="bottom-head">
        <div role="tablist" aria-label="Results" className="bottom-tabs">
          {tabs.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              id={`bottom-tab-${t}`}
              aria-selected={tab === t}
              aria-controls="bottom-tabpanel"
              className="tab"
              onClick={() => onTab(t)}
            >
              {TAB_LABEL[t]}
              {counts[t] != null && <span className="tab-count mono">{counts[t]}</span>}
            </button>
          ))}
        </div>
        <span className="mono muted small">
          {tab === 'tests' && (selected ? 'on the selected range' : 'on the full window')}
          {tab === 'data' && 'values at the crosshair'}
          {tab === 'cleaning' && `${log.feeds} data feed${log.feeds === 1 ? '' : 's'} on screen`}
          {tab === 'screen' && 'Solana DEX pools'}
        </span>
      </div>
      <div id="bottom-tabpanel" role="tabpanel" aria-labelledby={`bottom-tab-${tab}`} className="bottom-body">
        {tab === 'tests' && <TestsTab tests={tests} errors={testErrors} hasTests={hasTests} selected={selected} onInspect={onInspect} onRetry={onRetry} labelOf={labelOf} />}
        {tab === 'data' && <DataWindow model={model} hover={hover} fallbackT={fallbackT} />}
        {tab === 'cleaning' && <CleaningLog log={log} />}
        {tab === 'screen' && screen}
      </div>
    </section>
  );
}

function TestsTab({
  tests,
  errors,
  hasTests,
  selected,
  onInspect,
  onRetry,
  labelOf,
}: {
  tests: (StudyResult & { payload: TestPayload })[];
  errors: { key: string; id: string; error: string }[];
  hasTests: boolean;
  selected: boolean;
  onInspect?: (r: StudyResult) => void;
  onRetry?: (key: string) => void;
  labelOf?: (studyId: string) => string;
}) {
  if (!hasTests)
    return (
      <State compact kind="empty" title="No tests in this workspace">
        Add one from ＋ Analysis › Statistical tests, or type “test granger” in the command bar.
      </State>
    );
  return (
    <div role="table" className="tests">
      <div className="test-row mono head" role="row">
        <span role="columnheader">Test</span>
        <span role="columnheader">Question</span>
        <span role="columnheader">Statistic</span>
        <span role="columnheader">p / q</span>
        <span role="columnheader" className="right">
          Verdict
        </span>
      </div>
      {tests.map((t, i) => (
        <TestRow key={`${t.studyId}-${i}`} result={t} label={labelOf?.(t.studyId)} onInspect={onInspect ? () => onInspect(t) : undefined} />
      ))}
      {errors.map((e) => (
        <div key={e.key} className="test-row mono error" role="row">
          <span role="cell">{labelOf?.(e.id) ?? e.id}</span>
          <span role="cell" className="span-rest">
            {plainError(e.error)}
            {stateHint(e.error) && <span className="sans muted"> · {stateHint(e.error)}</span>}
            {onRetry && (
              <>
                {' '}
                <RetryButton onRetry={() => onRetry(e.key)} />
              </>
            )}
          </span>
        </div>
      ))}
      {tests.length === 0 && errors.length === 0 && <State compact kind="loading" title={`Running tests${selected ? ' on the selected range' : ''}…`} />}
    </div>
  );
}

function DataWindow({ model, hover, fallbackT }: { model: ChartPane[]; hover: HoverStore; fallbackT: Sec | null }) {
  const hoverT = useSyncExternalStore(hover.subscribe, hover.get, () => null);
  const t = hoverT ?? fallbackT;
  if (model.length === 0) return <div className="muted small pad">No panes on the chart, so there are no values to read.</div>;
  if (t == null) return <div className="muted small pad">Move the pointer over the chart to read every pane at one time.</div>;
  const rows = dataWindowRows(model, t);
  return (
    <div className="datawin">
      <div className="datawin-head mono">
        <span>{formatDay(t)}</span>
        <span className="muted">{hoverT != null ? 'at the crosshair' : 'latest (no crosshair)'}</span>
      </div>
      <div className="datawin-grid mono" role="table" aria-label="Values at the crosshair">
        {rows.map((r) => (
          <div key={`${r.paneId}:${r.line}`} className="datawin-row" role="row">
            <span role="cell" className="datawin-name">
              <span className="legend-swatch" style={{ background: r.color }} aria-hidden="true" />
              {r.line}
              <span className="dim"> · {r.pane}</span>
            </span>
            <span role="cell" className="right" title={provenanceTitle(r.provenance, r.cadence)}>
              {r.value == null ? '—' : fmtNum(r.value)}
              {r.lo != null && r.hi != null && (
                <span className="muted">
                  {' '}
                  [{fmtNum(r.lo)}, {fmtNum(r.hi)}]
                </span>
              )}
              {r.carried && r.at != null && <span className="dim" title="No point at this time; showing the last value before it"> · as of {formatDay(r.at, false)}</span>}
              <StaleTag provenance={r.provenance} cadence={r.cadence} />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function CleaningLog({ log }: { log: ReturnType<typeof cleaningLog> }) {
  if (log.rows.length === 0)
    return (
      <div className="muted small pad">
        No cleaning steps were reported for the {log.feeds} data feed{log.feeds === 1 ? '' : 's'} on screen. Steps such as gap fills, outlier caps,
        calendar alignment and honeypot exclusion appear here as the data service reports them.
      </div>
    );
  return (
    <div role="table" className="cleanlog mono" aria-label="Cleaning log">
      <div className="clean-row head" role="row">
        <span role="columnheader">Step</span>
        <span role="columnheader" className="right">
          Count
        </span>
        <span role="columnheader">What changed and why</span>
        <span role="columnheader">Feed</span>
        <span role="columnheader">Used by</span>
      </div>
      {log.rows.map((r, i) => (
        <div key={i} className="clean-row" role="row">
          <span role="cell">{CLEANING_LABEL[r.kind] ?? r.kind}</span>
          <span role="cell" className="right">
            {r.count}
          </span>
          <span role="cell" className="sans">
            {r.detail}
          </span>
          <span role="cell" className="dim">
            {r.source === 'coingecko' ? 'Data by CoinGecko API' : (SOURCE_LABEL[r.source] ?? r.source)} · {feedLabel(r)} · {formatClock(r.asOf)}
            {r.sample && <span className="tag-sample">sample</span>}
          </span>
          <span role="cell" className="dim">
            {r.usedBy}
          </span>
        </div>
      ))}
    </div>
  );
}
