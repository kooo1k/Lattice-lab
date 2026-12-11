'use client';

import type { Instrument, Placement, Provenance, StudyDef, StudyResult } from '@contracts';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError, type Range } from '@/lib/api';
import { buildChartModel, seriesToPane, type OverlaySource, type PaneSource } from '@/lib/chartModel';
import { buildRegistry, defaultParams, describePayload, PLACEMENT_HINT, PLACEMENT_LABEL, PLACEMENTS, splitResults, type Registry } from '@/lib/registry';
import { formatDay, lastDays, secToIso } from '@/lib/time';
import { useReportProvenance } from './ProvenanceProvider';
import type { SelectedRange } from './StackedChart';
import { StudyResultView, TestRow, VerdictBadge } from './StudyResultView';

const StackedChart = dynamic(() => import('./StackedChart').then((m) => m.StackedChart), {
  ssr: false,
  loading: () => <div className="chart-loading">Loading chart…</div>,
});

type Load<T> = { status: 'loading' } | { status: 'ok'; value: T } | { status: 'error'; error: string };

const DEFAULT_RANGE: Range = lastDays(365);
/** The price pane the demo puts first. Read through GET /series. */
const PRICE_PANE = { id: 'btc', field: 'price', freq: '1d' } as const;
/** Lens and test studies re-run on the selected range; panes and overlays keep the full window. */
const RANGE_PLACEMENTS: readonly Placement[] = ['lens', 'test'];

export function Workstation() {
  const [registry, setRegistry] = useState<Load<Registry>>({ status: 'loading' });
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [runs, setRuns] = useState<Record<string, Load<StudyResult>>>({});
  const [price, setPrice] = useState<Load<PaneSource & { provenance: Provenance }>>({ status: 'loading' });
  const [selection, setSelection] = useState<SelectedRange | null>(null);
  const runSeq = useRef(0);

  // Catalogue, instruments and the price pane.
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
    api
      .series({ ids: [PRICE_PANE.id], field: PRICE_PANE.field, freq: PRICE_PANE.freq, ...DEFAULT_RANGE })
      .then((list) => {
        if (!alive) return;
        const s = list[0];
        if (!s || s.points.length === 0) throw new Error('GET /series returned no points for btc');
        setPrice({ status: 'ok', value: { ...seriesToPane(s, 'BTC'), provenance: s.provenance } });
      })
      .catch((e) => alive && setPrice({ status: 'error', error: describeError(e) }));
    return () => {
      alive = false;
    };
  }, []);

  const run = useCallback((defs: StudyDef[], range: Range) => {
    const seq = ++runSeq.current;
    setRuns((r) => {
      const next = { ...r };
      for (const d of defs) next[d.id] = { status: 'loading' };
      return next;
    });
    for (const d of defs) {
      api
        .runStudy({ studyId: d.id, params: defaultParams(d), range })
        .then((res) => {
          if (seq !== runSeq.current && RANGE_PLACEMENTS.includes(d.placement)) return; // superseded by a newer range
          setRuns((r) => ({ ...r, [d.id]: { status: 'ok', value: res } }));
        })
        .catch((e) => setRuns((r) => ({ ...r, [d.id]: { status: 'error', error: describeError(e) } })));
    }
  }, []);

  // First run: every study in the catalogue, on the default window. The "+ Analysis" picker (BL-05) will replace this.
  useEffect(() => {
    if (registry.status === 'ok') run(registry.value.defs, DEFAULT_RANGE);
  }, [registry, run]);

  const onSelect = useCallback(
    (sel: SelectedRange | null) => {
      setSelection(sel);
      if (registry.status !== 'ok') return;
      const defs = registry.value.defs.filter((d) => RANGE_PLACEMENTS.includes(d.placement));
      run(defs, sel ? { from: secToIso(sel.from), to: secToIso(sel.to) } : DEFAULT_RANGE);
    },
    [registry, run],
  );

  const results = useMemo(
    () => Object.values(runs).flatMap((r) => (r.status === 'ok' ? [r.value] : [])),
    [runs],
  );
  const split = useMemo(() => splitResults(results), [results]);

  const model = useMemo(() => {
    const panes: PaneSource[] = [];
    if (price.status === 'ok') panes.push(price.value);
    for (const r of split.panes) panes.push({ id: `study:${r.studyId}`, studyId: r.studyId, payload: r.payload });
    const overlays: OverlaySource[] = split.overlays.map((r) => ({ studyId: r.studyId, payload: r.payload }));
    return buildChartModel(panes, overlays);
  }, [price, split]);

  const provenance = useMemo(() => {
    const all = results.flatMap((r) => r.provenance);
    if (price.status === 'ok') all.push(price.value.provenance);
    return all;
  }, [results, price]);
  useReportProvenance('workstation', provenance);

  const symbol = useCallback((id: unknown) => instruments.find((i) => i.id === id)?.symbol ?? String(id ?? '—'), [instruments]);
  const firstPaneDef = registry.status === 'ok' ? registry.value.defs.find((d) => d.inputs.some((i) => i.name === 'y')) : undefined;
  const pair = firstPaneDef ? defaultParams(firstPaneDef) : null;
  const days = selection ? Math.round((selection.to - selection.from) / 86400) : null;

  if (registry.status === 'loading') return <div className="state">Loading the study catalogue…</div>;
  if (registry.status === 'error')
    return (
      <div className="state error">
        Could not load the study catalogue. {registry.error}
        <div className="muted small">Is the API running on {process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000'}?</div>
      </div>
    );

  const reg = registry.value;
  return (
    <div className="ws">
      <div className="toolbar">
        {pair && (
          <>
            <span className="chip mono">{symbol(pair.y)}</span>
            <span className="muted">vs</span>
            <span className="chip mono">{symbol(pair.x)}</span>
            <span className="vsep" />
          </>
        )}
        <button type="button" className="btn-primary" disabled title="The analysis catalogue is not built yet">
          ＋ Analysis
        </button>
        <span className="mono muted">
          {reg.defs.length} analyses · {PLACEMENTS.filter((p) => reg.byPlacement[p].length).length} placements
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
        </span>
      </div>

      <div className="ws-body">
        <aside className="side" aria-label="Active studies">
          <div className="side-head">Active studies</div>
          <StudyStatus
            name="BTC price"
            sub={`GET /series · ${PRICE_PANE.field} ${PRICE_PANE.freq}`}
            placement="pane"
            load={price.status === 'ok' ? { status: 'ok', value: null } : price}
          />
          {PLACEMENTS.map((pl) =>
            reg.byPlacement[pl].length ? (
              <div key={pl} className="side-group">
                <div className="side-sub" title={PLACEMENT_HINT[pl]}>
                  {PLACEMENT_LABEL[pl]}
                </div>
                {reg.byPlacement[pl].map((d) => (
                  <StudyStatus key={d.id} name={d.name} sub={d.method} placement={pl} load={runs[d.id] ?? { status: 'loading' }} />
                ))}
              </div>
            ) : null,
          )}
        </aside>

        <main className="center">
          <div className="chart-area">
            <StackedChart panes={model} selection={selection} onSelect={onSelect} />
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
              {split.tests.map((r) => (
                <TestRow key={r.studyId} result={r} />
              ))}
              {reg.byPlacement.test
                .filter((d) => runs[d.id]?.status === 'error')
                .map((d) => (
                  <div key={d.id} className="test-row mono error" role="row">
                    <span role="cell">{d.id}</span>
                    <span role="cell" className="span-rest">
                      {(runs[d.id] as { error: string }).error}
                    </span>
                  </div>
                ))}
              {reg.byPlacement.test.length === 0 && <div className="muted small pad">No tests in the catalogue.</div>}
            </div>
          </section>
        </main>

        <aside className="lens" aria-label="Lens results">
          <div className="side-head">Lenses {selection && <span className="muted">· selected range</span>}</div>
          <div className="lens-list">
            {split.lenses.map((r) => (
              <StudyResultView key={r.studyId} result={r} />
            ))}
            {split.unknown.map((r) => (
              <StudyResultView key={r.studyId} result={r} />
            ))}
            {split.lenses.length === 0 && <div className="muted small pad">No lens results yet.</div>}
          </div>
        </aside>
      </div>
    </div>
  );
}

function StudyStatus({
  name,
  sub,
  placement,
  load,
}: {
  name: string;
  sub: string;
  placement: Placement;
  load: Load<StudyResult | null>;
}) {
  const result = load.status === 'ok' ? load.value : null;
  return (
    <div className={`study-item status-${load.status}`} data-placement={placement}>
      <div className="study-line">
        <span className="study-name">{name}</span>
        {load.status === 'loading' && <span className="muted small">running…</span>}
        {load.status === 'error' && <span className="tag-error">error</span>}
        {result?.verdict && <VerdictBadge verdict={result.verdict} />}
      </div>
      <div className="mono muted small">{load.status === 'error' ? load.error : result ? describePayload(result) : sub}</div>
    </div>
  );
}
