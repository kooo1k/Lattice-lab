'use client';

import type { Instrument, Placement, Provenance, Series, StudyResult } from '@contracts';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError, type Range } from '@/lib/api';
import { buildChartModel, seriesToPane, type OverlaySource, type PaneSource } from '@/lib/chartModel';
import { buildRegistry, describePayload, PLACEMENT_HINT, PLACEMENT_LABEL, PLACEMENTS, splitResults, type Registry } from '@/lib/registry';
import { formatDay, lastDays, secToIso } from '@/lib/time';
import { countByCategory, type CategoryFilter } from '@/lib/catalogue';
import type { ItemRef, StudyRef } from '@/lib/workspace';
import { AnalysisCatalogue } from './AnalysisCatalogue';
import { useReportProvenance } from './ProvenanceProvider';
import type { SelectedRange } from './StackedChart';
import { StudyResultView, TestRow, VerdictBadge } from './StudyResultView';
import { useWorkspace } from './useWorkspace';

const StackedChart = dynamic(() => import('./StackedChart').then((m) => m.StackedChart), {
  ssr: false,
  loading: () => <div className="chart-loading">Loading chart…</div>,
});

type Load<T> = { status: 'loading' } | { status: 'ok'; value: T } | { status: 'error'; error: string };
type RunValue = { kind: 'study'; result: StudyResult } | { kind: 'series'; series: Series };
type Run = Load<RunValue> & { rangeKey: string };

const DEFAULT_RANGE: Range = lastDays(365);
/** Lens and test studies run on the selected range; panes and overlays keep the full window. */
const RANGE_PLACEMENTS: readonly Placement[] = ['lens', 'test'];

function itemRange(item: ItemRef, selection: SelectedRange | null): Range {
  if (selection && RANGE_PLACEMENTS.includes(item.placement)) return { from: secToIso(selection.from), to: secToIso(selection.to) };
  return DEFAULT_RANGE;
}

export function Workstation({ workspaceId = 'macro' }: { workspaceId?: string }) {
  const [registry, setRegistry] = useState<Load<Registry>>({ status: 'loading' });
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [runs, setRuns] = useState<Record<string, Run>>({});
  const wanted = useRef<Record<string, string>>({});
  const [catalogue, setCatalogue] = useState<{ open: boolean; category: CategoryFilter }>({ open: false, category: 'all' });

  useEffect(() => {
    let alive = true;
    api
      .studies()
      .then((defs) => alive && setRegistry({ status: 'ok', value: buildRegistry(defs) }))
      .catch((e) => alive && setRegistry({ status: 'error', error: describeError(e) }));
    api
      .instruments()
      .then((xs) => alive && setInstruments(xs))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const reg = registry.status === 'ok' ? registry.value : null;
  const { doc, dispatch, reset, restored, storageError } = useWorkspace(workspaceId, reg);
  const selection = doc?.selection ?? null;

  const symbol = useCallback((id: unknown) => instruments.find((i) => i.id === id)?.symbol ?? String(id ?? '—'), [instruments]);

  // Run each item that has no result for the range it needs. Late answers for an older range are dropped.
  useEffect(() => {
    if (!doc) return;
    for (const item of doc.items) {
      const range = itemRange(item, doc.selection);
      const rk = `${range.from}|${range.to}`;
      if (wanted.current[item.key] === rk) continue;
      wanted.current[item.key] = rk;
      setRuns((r) => ({ ...r, [item.key]: { status: 'loading', rangeKey: rk } }));
      const p: Promise<RunValue> =
        item.source === 'series'
          ? api.series({ ids: [item.instrumentId], field: item.field, freq: item.freq, ...range }).then((list) => {
              const s = list.find((x) => x.instrumentId === item.instrumentId) ?? list[0];
              if (!s || s.points.length === 0) throw new Error(`GET /series returned no points for ${item.instrumentId}`);
              return { kind: 'series', series: s };
            })
          : api.runStudy({ studyId: item.studyId, params: item.params, range }).then((result) => ({ kind: 'study', result }));
      p.then((value) => {
        if (wanted.current[item.key] === rk) setRuns((r) => ({ ...r, [item.key]: { status: 'ok', value, rangeKey: rk } }));
      }).catch((e) => {
        if (wanted.current[item.key] === rk) setRuns((r) => ({ ...r, [item.key]: { status: 'error', error: describeError(e), rangeKey: rk } }));
      });
    }
  }, [doc]);

  const items = useMemo(() => doc?.items ?? [], [doc]);

  /** Study results of the current items, in document order. */
  const results = useMemo(
    () =>
      items.flatMap((i) => {
        const r = runs[i.key];
        return r?.status === 'ok' && r.value.kind === 'study' ? [{ key: i.key, item: i, result: r.value.result }] : [];
      }),
    [items, runs],
  );
  const split = useMemo(() => splitResults(results.map((r) => r.result)), [results]);
  const keyOf = useMemo(() => new Map(results.map((r) => [r.result, r.key])), [results]);

  const model = useMemo(() => {
    const panes: PaneSource[] = [];
    const overlays: OverlaySource[] = [];
    for (const i of items) {
      const r = runs[i.key];
      if (r?.status !== 'ok') continue;
      if (r.value.kind === 'series') {
        panes.push({ ...seriesToPane(r.value.series, symbol(i.source === 'series' ? i.instrumentId : '')), id: i.key });
        continue;
      }
      const res = r.value.result;
      if (res.payload.kind === 'pane') panes.push({ id: i.key, studyId: res.studyId, payload: res.payload });
      else if (res.payload.kind === 'overlay')
        overlays.push({ studyId: res.studyId, payload: res.payload, target: i.source === 'study' ? i.target : undefined });
    }
    return buildChartModel(panes, overlays);
  }, [items, runs, symbol]);

  const provenance = useMemo(() => {
    const all: Provenance[] = [];
    for (const i of items) {
      const r = runs[i.key];
      if (r?.status !== 'ok') continue;
      if (r.value.kind === 'series') all.push(r.value.series.provenance);
      else all.push(...r.value.result.provenance);
    }
    return all;
  }, [items, runs]);
  useReportProvenance('workstation', provenance);

  const onSelect = useCallback((sel: SelectedRange | null) => dispatch({ type: 'select', range: sel }), [dispatch]);
  const openCatalogue = useCallback((category: CategoryFilter = 'all') => setCatalogue({ open: true, category }), []);
  const closeCatalogue = useCallback(() => setCatalogue((c) => ({ ...c, open: false })), []);
  const onAdd = useCallback((ref: StudyRef) => dispatch({ type: 'add', ref }), [dispatch]);
  const activeKeys = useMemo(() => new Set(items.map((i) => i.key)), [items]);
  const onStretch = useCallback((stretch: Record<string, number>) => dispatch({ type: 'paneStretch', stretch }), [dispatch]);

  if (registry.status === 'loading') return <div className="state">Loading the study catalogue…</div>;
  if (registry.status === 'error')
    return (
      <div className="state error">
        Could not load the study catalogue. {registry.error}
        <div className="muted small">Is the API running on {process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000'}?</div>
      </div>
    );
  if (!doc) return <div className="state">Opening the workspace…</div>;

  const r = registry.value;
  const pairItem = items.find((i): i is Extract<ItemRef, { source: 'study' }> => i.source === 'study' && 'y' in i.params && 'x' in i.params);
  const days = selection ? Math.round((selection.to - selection.from) / 86400) : null;
  const nameOf = (i: ItemRef) => (i.source === 'series' ? `${symbol(i.instrumentId)} ${i.field}` : (r.byId.get(i.studyId)?.name ?? i.studyId));
  const subOf = (i: ItemRef) => (i.source === 'series' ? `GET /series · ${i.field} ${i.freq}` : (r.byId.get(i.studyId)?.method ?? ''));
  const testErrors = items.filter((i) => i.placement === 'test' && runs[i.key]?.status === 'error');

  return (
    <div className="ws">
      <div className="toolbar">
        {pairItem && (
          <>
            <span className="chip mono">{symbol(pairItem.params.y)}</span>
            <span className="muted">vs</span>
            <span className="chip mono">{symbol(pairItem.params.x)}</span>
            <span className="vsep" />
          </>
        )}
        <button type="button" className="btn-primary" onClick={() => openCatalogue()} aria-haspopup="dialog">
          ＋ Analysis
        </button>
        <span className="mono muted">
          {r.defs.length} analyses · {Object.entries(countByCategory(r.defs)).filter(([c, n]) => c !== 'all' && n > 0).length} categories
        </span>
        <span className="toolbar-right mono">
          {selection ? (
            <>
              Selected {formatDay(selection.from, false)} → {formatDay(selection.to, false)} · {days} days
              <button type="button" className="btn-ghost" onClick={() => onSelect(null)}>
                Clear
              </button>
            </>
          ) : (
            <span className="muted">Drag across the chart to select a range · double-click clears</span>
          )}
          <span className="vsep" />
          <span className={storageError ? 'error' : 'muted'} title={storageError ?? 'Saved in this browser (localStorage) after every change'}>
            {storageError ? 'Not saved' : restored ? 'Restored' : 'Autosaved'}
          </span>
          <button type="button" className="btn-ghost" onClick={reset} title="Replace this workspace with the default one">
            Reset
          </button>
        </span>
      </div>

      <div className="ws-body">
        <aside className="side" aria-label="Active studies">
          <div className="side-head">Active studies</div>
          {PLACEMENTS.map((pl) => {
            const group = items.filter((i) => i.placement === pl);
            if (!group.length) return null;
            return (
              <div key={pl} className="side-group">
                <div className="side-sub" title={PLACEMENT_HINT[pl]}>
                  {PLACEMENT_LABEL[pl]}
                </div>
                {group.map((i) => (
                  <StudyStatus
                    key={i.key}
                    name={nameOf(i)}
                    sub={subOf(i)}
                    run={runs[i.key]}
                    onRemove={() => dispatch({ type: 'remove', key: i.key })}
                  />
                ))}
              </div>
            );
          })}
          {items.length === 0 && (
            <div className="muted small pad">Nothing in this workspace yet. Use ＋ Analysis, or Reset for the default studies.</div>
          )}
        </aside>

        <main className="center">
          <div className="chart-area">
            <StackedChart
              panes={model}
              selection={selection}
              onSelect={onSelect}
              stretch={doc.layout.paneStretch}
              onStretchChange={onStretch}
            />
          </div>
          <section className="bottom" aria-label="Tests">
            <div className="bottom-head">
              <span className="tab is-active">Tests</span>
              <span className="mono muted">{selection ? 'on the selected range' : 'on the full window'}</span>
            </div>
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
              {split.tests.map((t) => (
                <TestRow key={keyOf.get(t)} result={t} />
              ))}
              {testErrors.map((i) => (
                <div key={i.key} className="test-row mono error" role="row">
                  <span role="cell">{i.source === 'study' ? i.studyId : i.key}</span>
                  <span role="cell" className="span-rest">
                    {(runs[i.key] as { error: string }).error}
                  </span>
                </div>
              ))}
              {items.every((i) => i.placement !== 'test') && <div className="muted small pad">No tests in this workspace.</div>}
            </div>
          </section>
        </main>

        <aside className="lens" aria-label="Lens results">
          <div className="side-head">Lenses {selection && <span className="muted">· selected range</span>}</div>
          <div className="lens-list">
            {split.lenses.map((l) => (
              <StudyResultView key={keyOf.get(l)} result={l} />
            ))}
            {split.lenses.length === 0 && <div className="muted small pad">No lens results yet.</div>}
          </div>
        </aside>
      </div>
      <AnalysisCatalogue
        open={catalogue.open}
        initialCategory={catalogue.category}
        defs={r.defs}
        activeKeys={activeKeys}
        panes={items.filter((i) => i.placement === 'pane').map((i) => ({ key: i.key, name: nameOf(i) }))}
        onAdd={onAdd}
        onClose={closeCatalogue}
      />
    </div>
  );
}

function StudyStatus({ name, sub, run, onRemove }: { name: string; sub: string; run?: Run; onRemove: () => void }) {
  const status = run?.status ?? 'loading';
  const result = run?.status === 'ok' && run.value.kind === 'study' ? run.value.result : null;
  return (
    <div className={`study-item status-${status}`}>
      <div className="study-line">
        <span className="study-name">{name}</span>
        {status === 'loading' && <span className="muted small">running…</span>}
        {status === 'error' && <span className="tag-error">error</span>}
        {result?.verdict && <VerdictBadge verdict={result.verdict} />}
        <button type="button" className="btn-x" onClick={onRemove} aria-label={`Remove ${name}`} title="Remove from workspace">
          ×
        </button>
      </div>
      <div className="mono muted small">{run?.status === 'error' ? run.error : result ? describePayload(result) : sub}</div>
    </div>
  );
}
