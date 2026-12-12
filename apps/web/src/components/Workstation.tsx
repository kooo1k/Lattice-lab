'use client';

import type { Instrument, Placement, Provenance, Series, StudyResult } from '@contracts';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError, type Range } from '@/lib/api';
import { createHoverStore } from '@/lib/bottomTabs';
import { buildChartModel, seriesToPane, unionTimes, type ChartPane, type OverlaySource, type PaneSource } from '@/lib/chartModel';
import type { Addable, Command, CommandContext } from '@/lib/command';
import { buildRegistry, defaultParams, describePayload, splitResults, type Registry } from '@/lib/registry';
import { formatDay, lastDays, secToIso } from '@/lib/time';
import { countByCategory, type CategoryFilter } from '@/lib/catalogue';
import { watchField } from '@/lib/sidebar';
import { currentPair, DEFAULT_ITEMS, seriesKey, studyName, type ItemRef, type StudyRef } from '@/lib/workspace';
import { AnalysisCatalogue } from './AnalysisCatalogue';
import { AppShell } from './AppShell';
import { useWorkspaceList } from './WorkspaceSwitcher';
import { CommandBar } from './CommandBar';
import { Inspector, type InspectTarget, type Layer } from './Inspector';
import { StudyTree, Watchlist, type TreeRow } from './Sidebar';
import { LensPanel, type LensTab } from './LensPanel';
import { useReportProvenance } from './ProvenanceProvider';
import type { SelectedRange } from './StackedChart';
import { BottomPanel } from './BottomPanel';
import { VerdictBadge } from './StudyResultView';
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
  // BL-10: which workspace this is. The list lives in localStorage, so a workspace of your own is known after mount.
  const list = useWorkspaceList();
  const entry = list.find((w) => w.id === workspaceId) ?? null;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const { doc, dispatch, reset, restored, storageError } = useWorkspace(workspaceId, entry?.name ?? workspaceId, entry ? reg : null);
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

  // Only pane and overlay results feed the chart. Keep the model (and so the chart) unchanged when only lens or
  // test results change, e.g. after a range selection, so the chart is not rebuilt under the pointer.
  const chartInputs = useMemo(() => {
    const out: { item: ItemRef; value: RunValue }[] = [];
    for (const i of items) {
      const r = runs[i.key];
      if (r?.status !== 'ok') continue;
      if (r.value.kind === 'series' || r.value.result.payload.kind === 'pane' || r.value.result.payload.kind === 'overlay')
        out.push({ item: i, value: r.value });
    }
    return out;
  }, [items, runs]);
  const modelCache = useRef<{ deps: unknown[]; model: ChartPane[] } | null>(null);
  const model = useMemo(() => {
    const deps: unknown[] = [symbol, ...chartInputs.flatMap(({ item, value }) => [item, value])];
    const prev = modelCache.current;
    if (prev && prev.deps.length === deps.length && prev.deps.every((d, k) => d === deps[k])) return prev.model;
    const panes: PaneSource[] = [];
    const overlays: OverlaySource[] = [];
    for (const { item: i, value } of chartInputs) {
      if (value.kind === 'series') {
        panes.push({ ...seriesToPane(value.series, symbol(i.source === 'series' ? i.instrumentId : '')), id: i.key });
        continue;
      }
      const res = value.result;
      if (res.payload.kind === 'pane') panes.push({ id: i.key, studyId: res.studyId, payload: res.payload });
      else if (res.payload.kind === 'overlay')
        overlays.push({ studyId: res.studyId, payload: res.payload, target: i.source === 'study' ? i.target : undefined });
    }
    const built = buildChartModel(panes, overlays);
    modelCache.current = { deps, model: built };
    return built;
  }, [chartInputs, symbol]);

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
  const [hover] = useState(createHoverStore);
  const nameOf = useCallback(
    (i: ItemRef) => {
      if (i.source === 'series') return `${symbol(i.instrumentId)} ${i.field}`;
      // Not in the catalogue: the result's own title reads better than a name made from the id.
      if (!reg?.byId.has(i.studyId)) {
        const run = runs[i.key];
        const p = run?.status === 'ok' && run.value.kind === 'study' ? run.value.result.payload : null;
        if (p && (p.kind === 'pane' || p.kind === 'lens')) return p.title;
      }
      return studyName(reg, i.studyId);
    },
    [symbol, reg, runs],
  );
  const cleaning = useMemo(
    () =>
      items.flatMap((i) => {
        const run = runs[i.key];
        if (run?.status !== 'ok') return [];
        return [{ usedBy: nameOf(i), provenance: run.value.kind === 'series' ? [run.value.series.provenance] : run.value.result.provenance }];
      }),
    [items, runs, nameOf],
  );
  const lastT = useMemo(() => {
    const ts = unionTimes(model);
    return ts.length ? ts[ts.length - 1] : null;
  }, [model]);
  const openCatalogue = useCallback((category: CategoryFilter = 'all') => setCatalogue({ open: true, category }), []);
  const closeCatalogue = useCallback(() => setCatalogue((c) => ({ ...c, open: false })), []);
  const onAdd = useCallback((ref: StudyRef) => dispatch({ type: 'add', ref }), [dispatch]);
  const activeKeys = useMemo(() => new Set(items.map((i) => i.key)), [items]);
  const lensTabs = useMemo<LensTab[]>(
    () =>
      items
        .filter((i) => i.placement === 'lens')
        .map((i) => {
          const run = runs[i.key];
          const name = nameOf(i);
          if (run?.status === 'ok' && run.value.kind === 'study') return { key: i.key, name, run: { status: 'ok', result: run.value.result } };
          if (run?.status === 'error') return { key: i.key, name, run: { status: 'error', error: run.error } };
          return { key: i.key, name, run: { status: 'loading' } };
        }),
    [items, runs, nameOf],
  );
  // The study the inspector shows (UI-03); a lens also becomes the active lens tab.
  const [focus, setFocus] = useState<string | null>(null);
  const [layer, setLayer] = useState<Layer>('glance');
  const closeInspector = useCallback(() => setFocus(null), []);
  const focusItem = useCallback(
    (key: string) => {
      setFocus(key);
      if (items.find((i) => i.key === key)?.placement === 'lens') dispatch({ type: 'lensTab', key });
    },
    [items, dispatch],
  );
  const onStretch = useCallback((stretch: Record<string, number>) => dispatch({ type: 'paneStretch', stretch }), [dispatch]);

  // Command bar (BL-06): what it can add, and how its commands change the workspace.
  const addable = useMemo<Addable[]>(() => {
    if (!reg) return [];
    const out: Addable[] = reg.defs.map((d) => ({ studyId: d.id, name: d.name, placement: d.placement, params: defaultParams(d), inputs: d.inputs }));
    for (const d of DEFAULT_ITEMS)
      if (d.source === 'study' && !reg.byId.has(d.studyId) && !out.some((a) => a.studyId === d.studyId))
        out.push({ studyId: d.studyId, name: studyName(reg, d.studyId), placement: d.placement, params: d.params ?? {}, inputs: [] });
    return out;
  }, [reg]);
  const cmdCtx = useMemo<CommandContext>(
    () => ({ addable, instruments, items, nameOf, now: Math.floor(Date.now() / 1000) }),
    [addable, instruments, items, nameOf],
  );
  const runCommands = useCallback(
    (cmds: Command[]): string => {
      const done: string[] = [];
      for (const c of cmds) {
        if (c.kind === 'add') dispatch({ type: 'add', ref: c.ref });
        else if (c.kind === 'instrument') dispatch({ type: 'instrument', y: c.y, x: c.x });
        else if (c.kind === 'remove') dispatch({ type: 'remove', key: c.key });
        else if (c.kind === 'range') dispatch({ type: 'select', range: c.range });
        else if (c.kind === 'watch') dispatch({ type: 'watch', instrumentId: c.instrumentId, on: c.on });
        else continue;
        done.push(c.label);
      }
      return done.join(' · ');
    },
    [dispatch],
  );
  const commandBar = registry.status === 'ok' && doc ? <CommandBar ctx={cmdCtx} onRun={runCommands} /> : undefined;
  const shell = (body: React.ReactNode) => (
    <AppShell workspace={workspaceId} commandBar={commandBar}>
      {body}
    </AppShell>
  );

  if (registry.status === 'loading') return shell(<div className="state">Loading the study catalogue…</div>);
  if (registry.status === 'error')
    return shell(
      <div className="state error">
        Could not load the study catalogue. {registry.error}
        <div className="muted small">Is the API running on {process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000'}?</div>
      </div>,
    );
  if (!entry && mounted)
    return shell(
      <div className="state">
        There is no workspace called “{workspaceId}” in this browser.
        <div className="muted small">
          Workspaces are saved in the browser they were made in. <Link href="/app">Open Macro liquidity</Link> or make a new one with ＋.
        </div>
      </div>,
    );
  if (!doc) return shell(<div className="state">Opening the workspace…</div>);

  const r = registry.value;
  const pair = currentPair(doc);
  const focusedItem = focus ? items.find((i) => i.key === focus) : undefined;
  const inspectTarget: InspectTarget | null = (() => {
    if (!focusedItem) return null;
    const name = nameOf(focusedItem);
    const run = runs[focusedItem.key];
    if (!run || run.status === 'loading') return { kind: 'loading', name };
    if (run.status === 'error') return { kind: 'error', name, error: run.error, studyId: focusedItem.source === 'study' ? focusedItem.studyId : undefined };
    return run.value.kind === 'study' ? { kind: 'study', name, result: run.value.result } : { kind: 'series', name, series: run.value.series };
  })();
  const days = selection ? Math.round((selection.to - selection.from) / 86400) : null;
  const subOf = (i: ItemRef) => (i.source === 'series' ? `GET /series · ${i.field} ${i.freq}` : (r.byId.get(i.studyId)?.method ?? 'not in the catalogue · run by id'));
  const testErrors = items.flatMap((i) => {
    const run = runs[i.key];
    return i.placement === 'test' && run?.status === 'error' ? [{ key: i.key, id: i.source === 'study' ? i.studyId : 'series', error: run.error }] : [];
  });

  return shell(
    <div className="ws">
      <div className="toolbar">
        {pair.y && pair.x && (
          <>
            <span className="chip mono" title="Y: the studied series. Change it from the watchlist or with “use ETH”.">
              {symbol(pair.y)}
            </span>
            <span className="muted">vs</span>
            <span className="chip mono" title="X: the driver. Change it from the watchlist (vs) or with “vs Reserves”.">
              {symbol(pair.x)}
            </span>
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
        <aside className="side" aria-label="Watchlist and active studies">
          <Watchlist
            ids={doc.watchlist}
            instruments={instruments}
            pair={pair}
            onUse={(id) => dispatch({ type: 'instrument', y: id })}
            onCompare={(id) => dispatch({ type: 'instrument', x: id })}
            onPin={(inst) => {
              const field = watchField(inst);
              dispatch({ type: 'add', ref: { key: seriesKey(inst.id, field, '1d'), source: 'series', placement: 'pane', instrumentId: inst.id, field, freq: '1d' } });
            }}
            pinned={(inst) => items.some((i) => i.source === 'series' && i.instrumentId === inst.id)}
            onWatch={(id, on) => dispatch({ type: 'watch', instrumentId: id, on })}
          />
          <StudyTree
            items={items}
            row={(i) => treeRow(i, nameOf(i), subOf(i), runs[i.key])}
            focused={focus}
            onFocus={focusItem}
            onRemove={(key) => dispatch({ type: 'remove', key })}
          />
        </aside>

        <main className="center">
          <div className="chart-area">
            <StackedChart
              panes={model}
              selection={selection}
              onSelect={onSelect}
              onHover={hover.set}
              stretch={doc.layout.paneStretch}
              onStretchChange={onStretch}
            />
          </div>
          <BottomPanel
            tab={doc.layout.bottomTab}
            onTab={(tab) => dispatch({ type: 'bottomTab', tab })}
            tests={split.tests}
            testErrors={testErrors}
            hasTests={items.some((i) => i.placement === 'test')}
            selected={selection != null}
            model={model}
            hover={hover}
            fallbackT={selection?.to ?? lastT}
            cleaning={cleaning}
            onInspect={(res) => {
              const hit = items.find((i) => {
                const run = runs[i.key];
                return run?.status === 'ok' && run.value.kind === 'study' && run.value.result === res;
              });
              if (hit) focusItem(hit.key);
            }}
          />
        </main>

        {inspectTarget ? (
          <Inspector target={inspectTarget} layer={layer} onLayer={setLayer} onClose={closeInspector} symbol={(id) => symbol(id)} />
        ) : (
          <LensPanel
            tabs={lensTabs}
            active={doc.lensTab}
            onTab={(key) => dispatch({ type: 'lensTab', key })}
            onAdd={() => openCatalogue('lens')}
            onInspect={focusItem}
            selected={selection != null}
          />
        )}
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
    </div>,
  );
}

function treeRow(i: ItemRef, name: string, sub: string, run?: Run): TreeRow {
  const status = run?.status ?? 'loading';
  const result = run?.status === 'ok' && run.value.kind === 'study' ? run.value.result : null;
  return {
    status,
    name,
    sub: run?.status === 'error' ? run.error : result ? describePayload(result) : sub,
    badge: result?.verdict ? <VerdictBadge verdict={result.verdict} /> : undefined,
  };
}
