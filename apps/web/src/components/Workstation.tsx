'use client';

import { DYNAMICS, type DynamicsId } from '@/lib/riskStudies';
import { CLASS_FILTERS } from '@/lib/regimeMap';
import { ModelPanel } from './ModelPanel';
import { plainError } from '@/lib/provenance';
import { reasonLabel } from '@/lib/reasons';
import { estimationOf, regimesOf } from '@/lib/model';
import { Workbench } from './Workbench';
import { CenterTabs, ModelCentre, ModelRail, type CenterView } from './ModelFitView';
import { asOfOf, RelationshipHead } from './ModelPage';
import Link from 'next/link';
import { recordedVars, WEEKEND_MODEL, weekendModel, withOutcomeLabel } from '@/lib/modelFit';
import { hypothesisFor, saveHypothesis } from '@/lib/hypothesisNotes';
import { mondayOpenNote } from '@/lib/weekendDiag';
import { SAMPLE_MODEL, useModelFit } from './useModelFit';
import { WeekendVerdict } from './WeekendVerdict';
import { ModelWorkspace } from './ModelWorkspace';
import { useRegimeFits } from './useRegimeFits';
import { StudyBlinkShare } from './BlinkShare';
import { weekendContrast } from '@/lib/weekend';
import { OnchainScreen } from './OnchainScreen';
import { TradeCost } from './TradeCost';
import { observedFreq } from '@/lib/freshness';
import type { Instrument, ModelPayload, Placement, Series, StudyResult } from '@contracts';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { API_URL, api, describeError, type Range, type WeekendAssets } from '@/lib/api';
import { failureSummary } from '@/lib/states';
import { createHoverStore } from '@/lib/bottomTabs';
import { buildChartModel, seriesToPane, unionTimes, type ChartPane, type OverlaySource, type PaneSource } from '@/lib/chartModel';
import type { Addable, Command, CommandContext } from '@/lib/command';
import { buildRegistry, defaultParams, describePayload, splitResults, type Registry } from '@/lib/registry';
import { formatDay, lastDays, secToIso } from '@/lib/time';
import type { CategoryFilter } from '@/lib/catalogue';
import { watchField } from '@/lib/sidebar';
import { currentPair, DEFAULT_ITEMS, MAX_FORMULA_TERMS, refFromDef, seriesKey, studyName, type ItemRef, type StudyRef } from '@/lib/workspace';
import { AnalysisCatalogue } from './AnalysisCatalogue';
import { AppShell } from './AppShell';
import { AppPageHeader } from './AppPageHeader';
import { useWorkspaceList } from './WorkspaceSwitcher';
import { CommandBar } from './CommandBar';
import { ResultPlaceholder } from './ResultPlaceholder';
import { RetryButton, State } from './State';
import { Inspector, type InspectTarget, type Layer } from './Inspector';
import { StudyTree, Watchlist, type TreeRow } from './Sidebar';
import { LensPanel, type LensTab } from './LensPanel';
import { useReportProvenance } from './ProvenanceProvider';
import type { SelectedRange } from './StackedChart';
import { BottomPanel } from './BottomPanel';
import { VerdictBadge } from './StudyResultView';
import { useWorkspace } from './useWorkspace';

import { EventToggles, useEventToggles, useMacroEvents } from './EventMarkers';
import { useReleaseOpener } from './MacroStudies';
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
  // The weekend-gap study tests the same full sample the weekend model fits (every weekend since tokenized trading
  // began), so its break test, influence checks and out-of-sample test describe the model on the page.
  if (item.source === 'study' && item.studyId === 'weekend_gap') return { from: WEEKEND_MODEL.from, to: DEFAULT_RANGE.to };
  if (selection && RANGE_PLACEMENTS.includes(item.placement)) return { from: secToIso(selection.from), to: secToIso(selection.to) };
  return DEFAULT_RANGE;
}

export function Workstation({ workspaceId = 'weekend' }: { workspaceId?: string }) {
  const [registry, setRegistry] = useState<Load<Registry>>({ status: 'loading' });
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [instrumentsError, setInstrumentsError] = useState<string | null>(null);
  // Model settings → Dynamics: the asset group the common-factors analysis uses.
  const [factorGroup, setFactorGroup] = useState('crypto');
  // UI-05: bumping these reloads the catalogue / instruments, or reruns items whose wanted range was cleared.
  const [reloadMeta, setReloadMeta] = useState(0);
  const [rerun, setRerun] = useState(0);
  /** Items Run model asked to run again: their next run is recorded in the ledger. */
  const deliberate = useRef(new Set<string>());
  const [runs, setRuns] = useState<Record<string, Run>>({});
  const wanted = useRef<Record<string, string>>({});
  const [catalogue, setCatalogue] = useState<{ open: boolean; category: CategoryFilter }>({ open: false, category: 'all' });

  useEffect(() => {
    let alive = true;
    setRegistry((r) => (r.status === 'ok' ? r : { status: 'loading' }));
    setInstrumentsError(null);
    api
      .studies()
      .then((defs) => alive && setRegistry({ status: 'ok', value: buildRegistry(defs) }))
      .catch((e) => alive && setRegistry({ status: 'error', error: describeError(e) }));
    api
      .instruments()
      .then((xs) => {
        if (!alive) return;
        setInstruments(xs);
        if (!xs.length) setInstrumentsError('GET /instruments returned an empty list.');
      })
      .catch((e) => alive && setInstrumentsError(describeError(e)));
    return () => {
      alive = false;
    };
  }, [reloadMeta]);
  const reloadCatalogue = useCallback(() => setReloadMeta((n) => n + 1), []);
  /** Run these items again (all failed ones when no keys are given). */
  const retry = useCallback((keys?: string[]) => {
    setRuns((r) => {
      const list = keys ?? Object.keys(r).filter((k) => r[k]?.status === 'error');
      for (const k of list) delete wanted.current[k];
      return r;
    });
    setRerun((n) => n + 1);
  }, []);

  /** Run model: refit the model and run the workspace's test again, both recorded in the ledger. */
  const runModel = () => {
    const tests = (doc?.items ?? []).filter((i) => i.source !== 'series' && i.studyId === 'weekend_gap').map((i) => i.key);
    for (const k of tests) deliberate.current.add(k);
    retry();
    if (tests.length) retry(tests);
    setModelSeq((n) => n + 1);
  };

  const reg = registry.status === 'ok' ? registry.value : null;
  // BL-10: which workspace this is. The list lives in localStorage, so a workspace of your own is known after mount.
  const list = useWorkspaceList();
  const entry = list.find((w) => w.id === workspaceId) ?? null;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const { doc, dispatch, reset, restored, storageError } = useWorkspace(workspaceId, entry?.name ?? workspaceId, entry ? reg : null);
  const selection = doc?.selection ?? null;

  // A hand-off from another page (the regime map's "Open in workstation"): ?y=…&x=… sets the model once, then the
  // query is dropped so a reload keeps the saved workspace.
  const handedOff = useRef(false);
  useEffect(() => {
    if (!doc || handedOff.current) return;
    handedOff.current = true;
    const q = new URLSearchParams(window.location.search);
    const y = q.get('y') ?? undefined;
    const x = q.get('x') ?? undefined;
    const asset = q.get('asset');
    if (!y && !x && !asset) return;
    if (asset) dispatch({ type: 'params', set: { asset } });
    if (y || x) dispatch({ type: 'instrument', y, x });
    window.history.replaceState(null, '', window.location.pathname);
  }, [doc, dispatch]);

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
          : api
              .runStudy({
                studyId: item.studyId,
                params: item.params,
                range,
                workspaceId,
                // Recorded only when Run model asked for it; the studies a page runs on load are not.
                record: deliberate.current.delete(item.key),
                ...(item.studyId === 'weekend_gap' && hypRef.current.trim() ? { hypothesis: hypRef.current.trim() } : {}),
              })
              .then((result) => ({ kind: 'study', result }));
      p.then((value) => {
        if (wanted.current[item.key] === rk) setRuns((r) => ({ ...r, [item.key]: { status: 'ok', value, rangeKey: rk } }));
      }).catch((e) => {
        if (wanted.current[item.key] === rk) setRuns((r) => ({ ...r, [item.key]: { status: 'error', error: describeError(e), rangeKey: rk } }));
      });
    }
  }, [doc, rerun, workspaceId]);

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
    const deps: unknown[] = [symbol, instruments, ...chartInputs.flatMap(({ item, value }) => [item, value])];
    const prev = modelCache.current;
    if (prev && prev.deps.length === deps.length && prev.deps.every((d, k) => d === deps[k])) return prev.model;
    const panes: PaneSource[] = [];
    const overlays: OverlaySource[] = [];
    for (const { item: i, value } of chartInputs) {
      if (value.kind === 'series') {
        const inst = instruments.find((x) => x.id === value.series.instrumentId);
        panes.push({
          ...seriesToPane(value.series, symbol(i.source === 'series' ? i.instrumentId : '')),
          id: i.key,
          provenance: [value.series.provenance],
          cadence: { freq: observedFreq(value.series.points) ?? value.series.freq, calendar: inst?.calendar },
        });
        continue;
      }
      const res = value.result;
      if (res.payload.kind === 'pane') panes.push({ id: i.key, studyId: res.studyId, payload: res.payload, provenance: res.provenance });
      else if (res.payload.kind === 'overlay')
        overlays.push({ studyId: res.studyId, payload: res.payload, target: i.source === 'study' ? i.target : undefined, provenance: res.provenance });
    }
    const built = buildChartModel(panes, overlays);
    modelCache.current = { deps, model: built };
    return built;
  }, [chartInputs, symbol, instruments]);


  const onSelect = useCallback((sel: SelectedRange | null) => dispatch({ type: 'select', range: sel }), [dispatch]);
  const [hover] = useState(createHoverStore);
  const nameOf = useCallback(
    (i: ItemRef) => {
      if (i.source === 'series') return `${symbol(i.instrumentId)} ${i.field}`;
      // A custom series goes by the name it was given.
      if (i.studyId === 'formula_series' && typeof i.params.name === 'string' && i.params.name) return i.params.name;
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
        if (run.value.kind === 'series') {
          const s = run.value.series;
          const calendar = instruments.find((x) => x.id === s.instrumentId)?.calendar;
          return [{ usedBy: nameOf(i), provenance: [s.provenance], cadence: { freq: observedFreq(s.points) ?? s.freq, calendar } }];
        }
        return [{ usedBy: nameOf(i), provenance: run.value.result.provenance }];
      }),
    [items, runs, nameOf, instruments],
  );
  useReportProvenance('workstation', cleaning);
  const lastT = useMemo(() => {
    const ts = unionTimes(model);
    return ts.length ? ts[ts.length - 1] : null;
  }, [model]);
  const openCatalogue = useCallback((category: CategoryFilter = 'all') => setCatalogue({ open: true, category }), []);
  const closeCatalogue = useCallback(() => setCatalogue((c) => ({ ...c, open: false })), []);
  const onAdd = useCallback((ref: StudyRef) => dispatch({ type: 'add', ref }), [dispatch]);
  const activeKeys = useMemo(() => new Set(items.map((i) => i.key)), [items]);
  // Run time: from the first item starting to the last one settling.
  const running = items.some((i) => runs[i.key]?.status === 'loading');
  const runStart = useRef<number | null>(null);
  const [ranIn, setRanIn] = useState<number | null>(null);
  useEffect(() => {
    if (running && runStart.current == null) runStart.current = performance.now();
    if (!running && runStart.current != null) {
      setRanIn((performance.now() - runStart.current) / 1000);
      runStart.current = null;
    }
  }, [running]);
  const catalogueIds = useMemo(() => new Set(reg ? reg.byId.keys() : []), [reg]);
  // Regression workbench (item 6): the live fit of the model in the toolbar, with the sample model as a labelled
  // fallback when it fails. The centre shows the model by default; "Charts and tests" keeps the panes and tests.
  // The view is saved with the workspace; a starter workspace says which it opens on (BL-11).
  const onchain = workspaceId === 'onchain';
  const [railOpen, setRailOpen] = useState(false);
  // Macro releases on the stacked panes: off by default, these charts are dense.
  const chartEvents = useMacroEvents();
  const [evOn, evToggle] = useEventToggles(false);
  const chartEventItems = useMemo(() => (chartEvents ? { all: chartEvents, on: evOn } : null), [chartEvents, evOn]);
  const stored: CenterView = doc?.layout.centerView ?? 'series';
  const centerView: CenterView = stored === 'pools' && !onchain ? 'series' : stored;
  const setCenterView = useCallback((view: CenterView) => dispatch({ type: 'centerView', view }), [dispatch]);
  // A release marker on the charts view opens the Model view, where the moves around releases are.
  useReleaseOpener(workspaceId === 'macro' && centerView === 'charts', () => setCenterView('series'));
  // A workspace's fixed model (the Weekend gap starter) is fitted live in place of the toolbar's model.
  const preset = doc?.model === 'weekend_gap';
  const [modelSeq, setModelSeq] = useState(0);
  const labelOf = useCallback((id: string) => instruments.find((i) => i.id === id)?.name ?? id, [instruments]);
  // Weekend gap: the tokenized stocks the API lists (GET /weekend/assets); the selected one is the weekend-gap
  // study's asset parameter, and the model is that asset's Monday gap on its weekend move.
  const [weekendAssets, setWeekendAssets] = useState<WeekendAssets | null>(null);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  useEffect(() => {
    if (!preset) return;
    let live = true;
    api
      .weekendAssets()
      .then((r) => live && setWeekendAssets(r))
      .catch((e: unknown) => live && setAssetsError(describeError(e)));
    return () => {
      live = false;
    };
  }, [preset]);
  const gapItem = items.find((i) => i.source === 'study' && i.studyId === 'weekend_gap');
  const assetId = gapItem && gapItem.source === 'study' && typeof gapItem.params.asset === 'string' ? gapItem.params.asset : null;
  const assetRow = weekendAssets?.assets.find((a) => a.asset === assetId) ?? null;
  const assetSymbol = assetRow?.symbol ?? (assetId ? instruments.find((i) => i.id === assetId)?.symbol ?? null : null);
  const fixedModel = useMemo(
    () => (preset && assetId ? weekendModel(assetId, { symbol: assetRow?.symbol ?? assetSymbol ?? assetId, underlying: assetRow?.underlying ?? assetSymbol ?? assetId }) : null),
    [preset, assetId, assetRow, assetSymbol],
  );
  // The user's hypothesis: sent with each run (the API keeps it in the ledger) and kept in this browser under the
  // run's reproducibility keys so it shows again when the run is opened.
  const [hypothesis, setHypothesis] = useState('');
  const hypRef = useRef(hypothesis);
  hypRef.current = hypothesis;
  const [sentHypothesis, setSentHypothesis] = useState('');
  const hypothesisNow = useCallback(() => hypRef.current, []);
  // Live fits by default; the example model from contracts/fixtures only when the API cannot be reached.
  const fit = useModelFit(doc ? items : null, doc?.terms ?? [], doc?.selection ?? null, modelSeq, { fixed: fixedModel, formulaTerms: doc?.formulaTerms, labelOf, workspaceId, hypothesis: hypothesisNow });
  const offline = fit.run.status === 'error' && fit.run.offline;
  const yLabel = preset ? (fixedModel?.yLabel ?? WEEKEND_MODEL.yLabel) : fit.y ? labelOf(fit.y) : '';
  const modelResult = useMemo(
    () => (fit.run.status === 'ok' ? withOutcomeLabel(fit.run.result, yLabel) : offline ? SAMPLE_MODEL : null),
    [fit.run, offline, yLabel],
  );
  const modelIsSample = modelResult === SAMPLE_MODEL;

  // Weekend gap: the verdict's contrast, from the workspace's weekend-gap study and the live model fit.
  const gapRun = useMemo(() => {
    if (!preset) return null;
    const item = items.find((i) => i.source === 'study' && i.studyId === 'weekend_gap');
    const run = item ? runs[item.key] : undefined;
    return run?.status === 'ok' && run.value.kind === 'study' ? run.value.result : run?.status === 'error' ? 'error' : 'loading';
  }, [preset, items, runs]);
  const shareResult = preset ? (gapRun && typeof gapRun !== 'string' ? gapRun : null) : (fit.run.status === 'ok' ? fit.run.result : null);
  const runKeys = useMemo(
    () => [modelIsSample ? null : modelResult?.params?.reproducibilityKey, gapRun && gapRun !== 'error' && gapRun !== 'loading' ? gapRun.params?.reproducibilityKey : null].map((k) => (typeof k === 'string' ? k : null)),
    [modelResult, modelIsSample, gapRun],
  );
  useEffect(() => {
    // A new run keeps the hypothesis on screen; opening a run that has one shows it.
    if (hypRef.current.trim()) saveHypothesis(runKeys, hypRef.current);
    else {
      const saved = runKeys.map(hypothesisFor).find(Boolean);
      if (saved) setHypothesis(saved);
    }
  }, [runKeys]);
  const onHypothesis = useCallback(
    (t: string) => {
      setHypothesis(t);
      saveHypothesis(runKeys, t);
    },
    [runKeys],
  );
  const contrast = useMemo(
    () => (gapRun && gapRun !== 'error' && gapRun !== 'loading' ? weekendContrast(gapRun, modelIsSample ? null : modelResult) : null),
    [gapRun, modelResult, modelIsSample],
  );
  const verdictBlock = !preset ? null : contrast ? (
    <WeekendVerdict c={contrast} note={mondayOpenNote(gapRun && gapRun !== 'error' && gapRun !== 'loading' ? gapRun : null) ?? undefined} />
  ) : (
    <div className="wv wv-pending" role="status">
      {gapRun === 'error' ? 'The out-of-sample test did not run; see the weekend-gap lens for the reason.' : 'Testing forecasts against the pre-open price…'}
    </div>
  );
  // Calm and stressed fits of the same model, for the regime shading (Weekend gap only).
  const regimeFits = useRegimeFits(preset && centerView !== 'charts' && fit.run.status === 'ok' && fit.request ? { ...fit.request, workspaceId } : null);
  // Macro liquidity: the workspace's volatility-regime spans and its Granger test, as the API returned them.
  const studyRun = (id: string): StudyResult | 'loading' | 'error' | null => {
    const item = items.find((i) => i.source === 'study' && i.studyId === id);
    if (!item) return null;
    const run = runs[item.key];
    return run?.status === 'ok' && run.value.kind === 'study' ? run.value.result : run?.status === 'error' ? 'error' : 'loading';
  };
  const regimeRun = studyRun('regime_shading');
  const grangerRun = studyRun('granger');
  const macroView =
    !preset && !onchain
      ? {
          seriesIds: [fit.y, ...fit.regressors].filter((id): id is string => !!id),
          regimes: regimeRun && typeof regimeRun === 'object' && regimeRun.payload.kind === 'overlay' ? (regimeRun.payload.shading ?? []) : [],
          regimesMethod: regimeRun && typeof regimeRun === 'object' && typeof regimeRun.params?.methodName === 'string' ? regimeRun.params.methodName : null,
          granger: grangerRun,
          xName: labelOf(grangerRun && typeof grangerRun === 'object' && typeof grangerRun.params?.x === 'string' ? grangerRun.params.x : (fit.regressors[0] ?? '')),
          yName: labelOf(grangerRun && typeof grangerRun === 'object' && typeof grangerRun.params?.y === 'string' ? grangerRun.params.y : (fit.y ?? '')),
        }
      : undefined;
  const modelGroups = useMemo(() => (modelResult ? [{ usedBy: modelIsSample ? 'Example model (offline)' : preset ? 'Weekend gap model' : 'Model fit', provenance: modelResult.provenance }] : []), [modelResult, modelIsSample, preset]);
  useReportProvenance('workstation-model', modelGroups);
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
    const out: Addable[] = reg.defs.map((d) => ({ studyId: d.id, name: studyName(reg, d.id), placement: d.placement, params: defaultParams(d), inputs: d.inputs }));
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
    <AppShell workspace={workspaceId} commandBar={commandBar} scroll>
      {body}
    </AppShell>
  );

  if (registry.status === 'loading')
    return shell(
      <div className="ph-page">
        <AppPageHeader title={entry?.name ?? 'Workstation'} />
        <ResultPlaceholder status="Loading the study catalogue…" />
      </div>,
    );
  if (registry.status === 'error')
    return shell(
      <State
        kind="error"
        title="Could not load the study catalogue"
        error={registry.error}
        action={[
          { label: 'Retry', onClick: reloadCatalogue },
          { label: 'See the recorded Weekend gap example', href: '/' },
        ]}
      >
        {API_URL ? 'The workstation runs every study on the Lattice API.' : 'The workstation needs the Lattice API, and no API address is set for this deployment.'}
      </State>,
    );
  if (!entry && mounted)
    return shell(
      <State
        kind="empty"
        title={`There is no workspace called “${workspaceId}” in this browser`}
        action={[{ label: 'Open Macro liquidity', href: '/app/macro' }]}
      >
        Workspaces are saved in the browser they were made in. Make a new one with ＋ in the header.
      </State>,
    );
  if (!doc) return shell(<State kind="loading" title="Opening the workspace…" />);

  const r = registry.value;
  const pair = currentPair(doc);
  const chartItems = items.filter((i) => i.placement === 'pane' || i.placement === 'overlay');
  const paneItems = items.filter((i) => i.placement === 'pane');
  const paneFailures = chartItems.filter((i) => runs[i.key]?.status === 'error');
  const panesLoading = paneItems.filter((i) => (runs[i.key]?.status ?? 'loading') === 'loading');
  const chartState =
    model.length > 0 ? null : paneItems.length === 0 ? (
      <State
        kind="empty"
        title="No panes on the chart"
        action={[
          { label: '＋ Add a pane', onClick: () => openCatalogue('time_series') },
          { label: 'Reset workspace', onClick: reset },
        ]}
      >
        Panes share one time axis: a price, a rolling beta, a correlation term structure. Add one, or use “pane” on a watchlist row.
      </State>
    ) : panesLoading.length > 0 ? (
      <State kind="loading" title={`Loading ${panesLoading.length === 1 ? nameOf(panesLoading[0]) : `${panesLoading.length} panes`}…`} />
    ) : paneFailures.length > 0 ? (
      <State
        kind="error"
        title={paneItems.length === 1 ? `${nameOf(paneItems[0])} could not be loaded` : 'None of the panes could be loaded'}
        error={(runs[paneFailures[0].key] as { error?: string }).error}
        action={{ label: 'Retry', onClick: () => retry(paneFailures.map((i) => i.key)) }}
      />
    ) : (
      <State kind="empty" title="The panes returned no points in this range">
        Every pane answered, but with nothing to draw. Try another instrument with “use ETH”.
      </State>
    );
  const failedCount = items.filter((i) => runs[i.key]?.status === 'error').length;
  const failed = failureSummary(items.length, failedCount);
  const focusedItem = focus ? items.find((i) => i.key === focus) : undefined;
  const yName = fit.y ? symbol(fit.y) : '—';
  const modelName = modelIsSample ? 'Example model (offline)' : preset ? 'Weekend gap model' : `Model: ${yName} ~ ${fit.regressors.map((id) => symbol(id)).join(' + ')}`;
  const inspectTarget: InspectTarget | null = (() => {
    if (focus === 'model' && modelResult) return { kind: 'study', name: modelName, result: modelResult };
    if (!focusedItem) return null;
    const name = nameOf(focusedItem);
    const run = runs[focusedItem.key];
    if (!run || run.status === 'loading') return { kind: 'loading', name };
    if (run.status === 'error') return { kind: 'error', name, error: run.error, studyId: focusedItem.source === 'study' ? focusedItem.studyId : undefined };
    return run.value.kind === 'study' ? { kind: 'study', name, result: run.value.result } : { kind: 'series', name, series: run.value.series };
  })();
  const days = selection ? Math.round((selection.to - selection.from) / 86400) : null;
  const subOf = (i: ItemRef) => (i.source === 'series' ? `${i.field} · ${i.freq === '1d' ? 'daily' : i.freq === '1w' ? 'weekly' : 'hourly'}` : (r.byId.get(i.studyId)?.method ?? 'not in the catalogue'));
  const testErrors = items.flatMap((i) => {
    const run = runs[i.key];
    return i.placement === 'test' && run?.status === 'error' ? [{ key: i.key, id: nameOf(i), error: run.error }] : [];
  });

  const pageMode = centerView === 'series' || centerView === 'table';
  const unitWord: [string, string] = preset ? ['weekend', 'weekends'] : ['day', 'days'];
  const workspaceName = entry?.name ?? 'Workstation';
  const factorGroups = [
    { id: 'model', label: 'This model’s series' },
    ...CLASS_FILTERS.filter((c) => c.id !== 'all' && instruments.filter((i) => i.assetClass === c.id).length >= 3).map((c) => ({ id: String(c.id), label: c.label })),
  ];
  const groupSeries = (g: string) =>
    g === 'model' ? [pair.y, pair.x, ...(doc.terms ?? [])].filter((v): v is string => !!v) : instruments.filter((i) => i.assetClass === g).map((i) => i.id);
  const dynamicsParams = (id: DynamicsId, g = factorGroup): Record<string, string | number> =>
    id === 'pca_factors'
      ? { series: groupSeries(g).join(',') }
      : id === 'var_irf'
        ? { ...(pair.x ? { x: pair.x } : {}), ...(pair.y ? { y: pair.y } : {}), ...(estimationOf(items).lags != null ? { maxlags: estimationOf(items).lags! } : {}) }
        : { ...(pair.x ? { x: pair.x } : {}), ...(pair.y ? { y: pair.y } : {}) };
  const addDynamics = (id: DynamicsId, g?: string) => {
    const def = r.byId.get(id);
    if (def) dispatch({ type: 'add', ref: refFromDef(def, { ...defaultParams(def), ...dynamicsParams(id, g) }) });
  };
  const removeDynamics = (id: DynamicsId) => {
    for (const i of items) if (i.source === 'study' && i.studyId === id) dispatch({ type: 'remove', key: i.key });
  };
  const dynamics = {
    on: new Set(items.flatMap((i) => (i.source === 'study' && DYNAMICS.some((d) => d.id === i.studyId) ? [i.studyId] : []))),
    available: new Set(DYNAMICS.map((d) => d.id).filter((id) => r.byId.has(id))),
    group: factorGroup,
    groups: factorGroups,
  };
  const bench = (
      <Workbench
        dynamics={dynamics}
        onDynamics={({ id, on, group }) => {
          if (group) {
            setFactorGroup(group);
            if (dynamics.on.has('pca_factors')) {
              removeDynamics('pca_factors');
              addDynamics('pca_factors', group);
            }
          }
          if (id && on) addDynamics(id);
          if (id && on === false) removeDynamics(id);
        }}
        instruments={instruments}
        y={pair.y}
        x={pair.x}
        terms={doc.terms ?? []}
        estimation={estimationOf(items)}
        regimes={regimesOf(items)}
        canShade={r.byId.has('regime_shading')}
        onY={(id) => dispatch({ type: 'instrument', y: id })}
        onX={(id) => dispatch({ type: 'instrument', x: id })}
        onAddTerm={(inst) => {
          const field = watchField(inst);
          dispatch({
            type: 'term',
            add: { instrumentId: inst.id, pane: { key: seriesKey(inst.id, field, '1d'), source: 'series', placement: 'pane', instrumentId: inst.id, field, freq: '1d' } },
          });
        }}
        onRemoveTerm={(id) => dispatch({ type: 'term', remove: id })}
        formulaTerms={doc.formulaTerms}
        onRemoveFormulaTerm={(id) => dispatch({ type: 'formulaTerm', remove: id })}
        onParams={(set) => dispatch({ type: 'params', set })}
        onShade={(on) => {
          const def = r.byId.get('regime_shading');
          if (on && def) dispatch({ type: 'add', ref: refFromDef(def, { ...defaultParams(def), ...(pair.y ? { y: pair.y } : {}) }) });
          if (!on) for (const i of items) if (i.source === 'study' && i.studyId === 'regime_shading') dispatch({ type: 'remove', key: i.key });
        }}
        onAnalysis={() => openCatalogue()}
        running={running || fit.run.status === 'loading'}
        share={!pageMode ? <StudyBlinkShare result={shareResult?.refusal ? null : shareResult} /> : undefined}
        fixedModel={
          preset ? { y: WEEKEND_MODEL.yLabel, terms: WEEKEND_MODEL.terms.map((t) => t.label ?? t.id), onLeave: () => dispatch({ type: 'clearModel' }) } : undefined
        }
        custom={
          r.byId.has('formula_series')
            ? {
                check: (expression, name) => {
                  const ref = refFromDef(r.byId.get('formula_series')!, { expression, name });
                  return api.runStudy({ studyId: 'formula_series', params: ref.params, range: itemRange(ref, doc.selection), workspaceId, record: false });
                },
                onChart: (expression, name) => dispatch({ type: 'add', ref: refFromDef(r.byId.get('formula_series')!, { expression, name }) }),
                onAddTerm:
                  (doc.formulaTerms?.length ?? 0) < MAX_FORMULA_TERMS
                    ? (expression, name) => dispatch({ type: 'formulaTerm', add: { label: name, formula: expression } })
                    : undefined,
              }
            : undefined
        }
        ranIn={ranIn}
        onRun={() => {
          runModel();
        }}
        status={
          <>
            {failed && (
              <span className="wb-status error" role="status">
                {failed}
                <button type="button" className="wb-link" onClick={() => retry()}>
                  Retry
                </button>
              </span>
            )}
            <span className={`wb-status${storageError ? ' error' : ''}`} title={storageError ?? 'Saved in this browser after every change'}>
              {storageError ? 'Not saved' : restored ? 'Restored' : 'Autosaved'}
              <button type="button" className="wb-link" onClick={reset} title="Replace this workspace with the default one">
                Reset
              </button>
            </span>
          </>
        }
      />
  );
  const centre = (
            <ModelCentre
              view={centerView === 'table' ? 'table' : 'series'}
              onView={setCenterView}
              pools={onchain}
              result={modelResult}
              request={preset ? fit.request : null}
              diagnostics={false}
              head={modelResult ? <RelationshipHead result={modelResult} unitWord={unitWord} /> : <div className="wsp-rel-head"><div className="wsp-rel-title"><h2>Observed relationship</h2></div></div>}
              state={
                fit.run.status === 'idle' ? (
                  <State kind="empty" title="Pick an outcome and a driver to fit a model">
                    Use the model field above: the outcome on the left of ~, the driver on the right.
                  </State>
                ) : fit.run.status === 'loading' ? (
                  <ResultPlaceholder status="Fitting the model…" />
                ) : fit.run.status === 'error' && !offline ? (
                  <State kind="error" title="The model could not be fitted" error={fit.run.error} action={{ label: 'Retry', onClick: () => setModelSeq((n) => n + 1) }} />
                ) : null
              }
              banner={
                <>
                {modelIsSample ? (
                  <div className="mf-banner" role="status">
                    <span>
                      <b>Offline.</b> The API cannot be reached, so this is the example model recorded with the app (
                      {SAMPLE_MODEL.payload.kind === 'model' ? SAMPLE_MODEL.payload.spec.y : 'sample'}), not a live fit
                      {preset ? '' : ` of ${yName} ~ ${fit.regressors.map((id) => symbol(id)).join(' + ')}`}.
                    </span>
                    <button type="button" className="wb-link" onClick={() => setModelSeq((n) => n + 1)}>
                      Retry
                    </button>
                  </div>
                ) : null}
                </>
              }
            />
  );
  const inspector = inspectTarget ? (
          <Inspector
            target={inspectTarget}
            layer={layer}
            onLayer={setLayer}
            onClose={closeInspector}
            symbol={(id) => symbol(id)}
            onRetry={focus ? () => retry([focus]) : undefined}
          />
  ) : null;

  return shell(
    <div className="ws">
      {pageMode ? (
        <ModelWorkspace
          title={preset ? `${workspaceName} · ${assetSymbol ?? '…'}` : `${workspaceName} · ${fit.y ? labelOf(fit.y) : 'no outcome yet'}`}
          outcome={yLabel || 'the outcome'}
          customTerms={doc.formulaTerms}
          outcomeNote={preset ? mondayOpenNote(gapRun && gapRun !== 'error' && gapRun !== 'loading' ? gapRun : null) : null}
          asOf={asOfOf(modelResult)}
          asset={
            preset ? (
              <label className="mw-select">
                <span className="sr-only">Asset</span>
                <select name="asset"
                  style={{ width: `calc(${Math.max(12, ...(weekendAssets?.assets ?? []).map((a) => `${a.symbol} · ${a.weekendCount} weekends`.length))}ch + 40px)` }}
                  value={assetId ?? ''}
                  onChange={(e) => {
                    setHypothesis('');
                    dispatch({ type: 'params', set: { asset: e.target.value } });
                  }}
                  disabled={!weekendAssets}
                  title={assetsError ? `The asset list did not load: ${plainError(assetsError)}` : weekendAssets ? `Eligible with at least ${weekendAssets.minWeekends} weekends; ${weekendAssets.strongVerdictMinWeekends} for a firm verdict` : 'Loading the assets…'}
                >
                  {!weekendAssets && assetId && <option value={assetId}>{assetSymbol ?? assetId}</option>}
                  {weekendAssets?.assets.map((a) => (
                    <option key={a.asset} value={a.asset} disabled={!a.eligible}>
                      {a.symbol} · {a.weekendCount} weekends{a.eligible ? '' : ` · ${reasonLabel(a.ineligibleReason ?? 'Not eligible')}`}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="mw-select">
                <span className="sr-only">Outcome</span>
                <select
                  name="outcome"
                  style={{ width: `calc(${Math.max(10, ...instruments.filter((i) => i.assetClass === 'crypto').map((i) => i.name.length))}ch + 40px)` }}
                  value={fit.y ?? ''}
                  onChange={(e) => {
                    setHypothesis('');
                    dispatch({ type: 'instrument', y: e.target.value });
                  }}
                  disabled={!instruments.length}
                  title="The outcome: any crypto series the API offers"
                >
                  {!fit.y && <option value="">Pick an outcome</option>}
                  {fit.y && !instruments.some((i) => i.id === fit.y && i.assetClass === 'crypto') && <option value={fit.y}>{labelOf(fit.y)}</option>}
                  {instruments
                    .filter((i) => i.assetClass === 'crypto')
                    .map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                </select>
              </label>
            )
          }
          settings={bench}
          python={modelResult?.pythonSnippet}
          actions={
            <>
              {/* The signal check trades a tokenized stock in its pool: only the weekend-gap model has one. */}
              {preset && (
                <Link
                  className="quiet-button"
                  href={assetId ? `/backtest?asset=${encodeURIComponent(assetId)}` : '/backtest'}
                  aria-disabled={assetRow && !assetRow.poolAddress ? true : undefined}
                  title={assetRow && !assetRow.poolAddress && assetRow.poolUnavailableReason ? reasonLabel(assetRow.poolUnavailableReason) : undefined}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 13.5h12M3.5 10.5l3-3.5 2.5 2 4-5" />
                  </svg>
                  Backtest
                </Link>
              )}
              <StudyBlinkShare result={shareResult?.refusal ? null : shareResult} quiet />
            </>
          }
          hypothesis={hypothesis}
          onHypothesis={onHypothesis}
          hypothesisSaved={hypothesis.trim() === sentHypothesis}
          onRun={() => {
            setSentHypothesis(hypRef.current.trim());
            runModel();
          }}
          running={running || fit.run.status === 'loading'}
          result={modelResult}
          gap={gapRun && gapRun !== 'error' && gapRun !== 'loading' ? gapRun : null}
          contrast={contrast}
          fits={regimeFits}
          cleaning={cleaning}
          workspaceId={workspaceId}
          unitWord={unitWord}
          studyName={(id) => studyName(reg, id)}
          instrumentName={labelOf}
          onCharts={() => setCenterView('charts')}
          macro={macroView}
          state={
            fit.run.status === 'idle' ? (
              <State kind="empty" title="Pick an outcome and a driver to fit a model">
                Open Model settings: the outcome on the left of ~, the driver on the right.
              </State>
            ) : fit.run.status === 'loading' ? (
              <ResultPlaceholder status="Fitting the model…" />
            ) : fit.run.status === 'error' && !offline ? (
              <State kind="error" title="The model could not be fitted" error={fit.run.error} action={{ label: 'Retry', onClick: () => setModelSeq((n) => n + 1) }} />
            ) : gapRun === 'loading' && modelResult ? (
              <ResultPlaceholder status="Checking the Weekend gap…" />
            ) : undefined
          }
          banner={
            modelIsSample ? (
              <div className="mf-banner" role="status">
                <span>
                  <b>Offline.</b> The API cannot be reached, so this is the example model recorded with the app, not a live fit.
                </span>
                <button type="button" className="wb-link" onClick={() => setModelSeq((n) => n + 1)}>
                  Retry
                </button>
              </div>
            ) : undefined
          }
        />
      ) : (
      <>
      {centerView === 'pools' ? <AppPageHeader title={`On-chain Solana${pair.y ? ` · ${symbol(pair.y)}` : ''}`} /> : bench}

      <div className="ws-body">
        <aside className={`side app-left-rail${railOpen ? ' is-open' : ''}`} aria-label="Model, sample, watchlist and analyses">
          <button className="app-rail-toggle" type="button" aria-expanded={railOpen} aria-label={`${railOpen ? 'Collapse' : 'Expand'} workspace panels`} onClick={() => setRailOpen((open) => !open)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="M9 5v14" />
            </svg>
          </button>
          {railOpen && <>
          <ModelPanel
            instruments={instruments}
            y={pair.y}
            x={pair.x}
            terms={doc.terms ?? []}
            ySeries={(() => {
              for (const i of items) {
                const run = runs[i.key];
                if (i.source === 'series' && i.instrumentId === pair.y && run?.status === 'ok' && run.value.kind === 'series') return run.value.series;
              }
              return null;
            })()}
            provenance={cleaning.flatMap((c) => c.provenance)}
            recorded={
              preset
                ? (() => {
                    const mp = modelResult?.payload.kind === 'model' ? (modelResult.payload as ModelPayload) : null;
                    return {
                      vars: recordedVars(fixedModel ?? WEEKEND_MODEL, mondayOpenNote(gapRun && gapRun !== 'error' && gapRun !== 'loading' ? gapRun : null)),
                      rows: mp?.fit.n ?? null,
                      unit: ['week', 'weeks'] as [string, string],
                      from: mp?.series[0]?.date ?? null,
                      to: mp?.series[mp.series.length - 1]?.date ?? null,
                      provenance: modelResult?.provenance ?? [],
                    };
                  })()
                : undefined
            }
            onAdd={(inst) => {
              if (preset) dispatch({ type: 'clearModel' });
              if (!pair.x) return dispatch({ type: 'instrument', x: inst.id });
              const field = watchField(inst);
              dispatch({
                type: 'term',
                add: { instrumentId: inst.id, pane: { key: seriesKey(inst.id, field, '1d'), source: 'series', placement: 'pane', instrumentId: inst.id, field, freq: '1d' } },
              });
            }}
            onCleaningLog={() => {
              setCenterView('charts');
              dispatch({ type: 'bottomTab', tab: 'cleaning' });
            }}
          />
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
            instrumentsError={instrumentsError}
            onRetryInstruments={reloadCatalogue}
          />
          <StudyTree
            items={items}
            row={(i) => ({ ...treeRow(i, nameOf(i), subOf(i), runs[i.key]), onRetry: () => retry([i.key]) })}
            focused={focus}
            onFocus={focusItem}
            onRemove={(key) => dispatch({ type: 'remove', key })}
          />
          </>}
        </aside>

        <main className="center">
          {centerView === 'pools' ? (
            <>
              <CenterTabs view={centerView} onView={setCenterView} pools />
              <div className="center-pools">
                <TradeCost />
                <OnchainScreen studyIds={catalogueIds} instruments={instruments} />
              </div>
            </>
          ) : centerView !== 'charts' ? (
            centre
          ) : (
          <>
          <CenterTabs view={centerView} onView={setCenterView} pools={onchain} />
          {verdictBlock && <div className="wv-wrap">{verdictBlock}</div>}
          <div className="chart-head">
            {selection ? (
              <>
                <span>
                  Selected {formatDay(selection.from, false)} → {formatDay(selection.to, false)} · {days} days
                </span>
                <button type="button" className="wb-link" onClick={() => onSelect(null)}>
                  Clear
                </button>
              </>
            ) : (
              <span className="dim">Drag across the chart to select a range · double-click clears</span>
            )}
            <EventToggles on={evOn} toggle={evToggle} />
            {chartState == null && paneFailures.length > 0 && (
              // A load error is a small status in the header, never a banner over the plot.
              <span className="chart-status" role="status" title={paneFailures.map((i) => nameOf(i)).join(', ')}>
                <span className="dot dot-down" aria-hidden="true" />
                {paneFailures.length === 1 ? `${nameOf(paneFailures[0])} did not load` : `${paneFailures.length} panes or overlays did not load`}
                <RetryButton onRetry={() => retry(paneFailures.map((i) => i.key))} />
              </span>
            )}
          </div>
          <div className="chart-area">
            {chartState ?? (
            <StackedChart
              events={chartEventItems}
              panes={model}
              height={Math.max(320, model.length * 190 + 30)}
              selection={selection}
              onSelect={onSelect}
              onHover={hover.set}
              stretch={doc.layout.paneStretch}
              onStretchChange={onStretch}
            />
            )}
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
            onRetry={(key) => retry([key])}
            labelOf={(id) => studyName(reg, id)}
            onInspect={(res) => {
              const hit = items.find((i) => {
                const run = runs[i.key];
                return run?.status === 'ok' && run.value.kind === 'study' && run.value.result === res;
              });
              if (hit) focusItem(hit.key);
            }}
          />
          </>
          )}
        </main>

        {inspector ? (
          inspector
        ) : centerView !== 'charts' && centerView !== 'pools' && modelResult ? (
          <ModelRail result={modelResult} name={modelName} sample={modelIsSample} onInspect={() => setFocus('model')} />
        ) : lensTabs.length > 0 ? (
          <LensPanel
            tabs={lensTabs}
            active={doc.lensTab}
            onTab={(key) => dispatch({ type: 'lensTab', key })}
            onAdd={() => openCatalogue('lens')}
            onInspect={focusItem}
            onRetry={(key) => retry([key])}
            selected={selection != null}
          />
        ) : null}
      </div>
      </>
      )}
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
    sub: run?.status === 'error' ? plainError(run.error) : result ? describePayload(result) : sub,
    badge: result?.verdict ? <VerdictBadge verdict={result.verdict} /> : undefined,
  };
}
