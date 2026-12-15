// Workspace document (BL-02): what is on screen, saved to localStorage and restored on reload.
// Pure data and pure functions; the React hook lives in components/useWorkspace.ts.
import { labelWords } from './format';
import { studyDisplayName } from './studyNames';
import { applyParams } from './model';
import type { Field, Freq, Placement, StudyDef } from '@contracts';
import { defaultParams, type Registry } from './registry';
import type { Sec } from './time';

export const WORKSPACE_VERSION = 1;

export type BottomTab = 'tests' | 'data' | 'cleaning' | 'screen';
/** 'pools' is the On-chain Solana workspace's own view: its pool screen, depth and exit liquidity (BL-16). */
export type CenterView = 'series' | 'table' | 'charts' | 'pools';
export const CENTER_VIEWS: readonly CenterView[] = ['series', 'table', 'charts', 'pools'];
export type ModelPreset = 'weekend_gap';
/** 'screen' (the on-chain pool screen, BL-16) shows only in workspaces that have it. */
export const BOTTOM_TABS: readonly BottomTab[] = ['tests', 'data', 'cleaning', 'screen'];

export interface StudyRef {
  key: string;
  source: 'study';
  studyId: string;
  placement: Placement;
  params: Record<string, string | number>;
  /** Overlays only: the key of the pane to draw on. Absent means the first pane. */
  target?: string;
}

export interface SeriesRef {
  key: string;
  source: 'series';
  placement: 'pane';
  instrumentId: string;
  field: Field;
  freq: Freq;
}

export type ItemRef = StudyRef | SeriesRef;

export interface WorkspaceDoc {
  version: typeof WORKSPACE_VERSION;
  id: string;
  name: string;
  /** In display order: panes top to bottom, lens tabs left to right. */
  items: ItemRef[];
  /** Key of the active lens tab. */
  lensTab: string | null;
  selection: { from: Sec; to: Sec } | null;
  /** Instrument ids in the watchlist (BL-09), in display order. */
  watchlist: string[];
  /** Extra model terms beyond the driver X (v2 toolbar), instrument ids in order. Drawn as panes; studies use X. */
  terms?: string[];
  /** Custom model terms: a name and a formula the API computes (Model settings › Add term › Custom series). */
  formulaTerms?: FormulaTerm[];
  /** A fixed model the workbench fits instead of the toolbar's model (the Weekend gap starter, BL-11). */
  model?: ModelPreset;
  layout: {
    /** Which centre view is open: the model (time series or data table) or the charts and tests. */
    centerView?: CenterView;
    bottomTab: BottomTab;
    /** Relative pane heights, by pane key (from dragging the pane separators). */
    paneStretch: Record<string, number>;
  };
}

export function studyKey(studyId: string, params: Record<string, string | number>): string {
  const p = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join(',');
  return p ? `${studyId}(${p})` : studyId;
}

export function seriesKey(instrumentId: string, field: Field, freq: Freq): string {
  return `series:${instrumentId}:${field}:${freq}`;
}

export function refFromDef(def: StudyDef, params = defaultParams(def)): StudyRef {
  return { key: studyKey(def.id, params), source: 'study', studyId: def.id, placement: def.placement, params };
}

/**
 * What the macro-liquidity workspace opens with (DEMO.md 0:15–1:15). A study GET /studies lists uses the
 * catalogue's placement and default params, overridden by any params given here; otherwise what is given here. POST /studies/run
 * also serves studies the catalogue does not list (regime shading and the lenses are fixture-backed for now).
 */
export type DefaultItem =
  | { source: 'study'; studyId: string; placement: Placement; params?: Record<string, string | number> }
  | Omit<SeriesRef, 'key'>;

export const DEFAULT_ITEMS: readonly DefaultItem[] = [
  { source: 'series', placement: 'pane', instrumentId: 'btc', field: 'price', freq: '1d' },
  { source: 'study', studyId: 'rolling_beta', placement: 'pane' },
  { source: 'study', studyId: 'rolling_corr_multi', placement: 'pane', params: { window: '30D,90D' } },
  { source: 'series', placement: 'pane', instrumentId: 'reserves', field: 'level', freq: '1w' },
  // Regimes on BTC's daily volatility: the API needs 90 aligned observations, and weekly reserves give 46.
  { source: 'study', studyId: 'regime_shading', placement: 'overlay', params: { y: 'btc' } },
  { source: 'study', studyId: 'structural_breaks', placement: 'overlay' },
  { source: 'study', studyId: 'regime_scatter', placement: 'lens', params: { x: 'us10y_real', y: 'btc' } },
  { source: 'study', studyId: 'corr_surface', placement: 'lens', params: { x: 'us10y_real', y: 'btc' } },
  { source: 'study', studyId: 'granger', placement: 'test' },
  { source: 'study', studyId: 'structural_break_test', placement: 'test' },
  { source: 'study', studyId: 'placebo', placement: 'test' },
];

export const DEFAULT_WATCHLIST: readonly string[] = ['btc', 'eth', 'sol', 'nvdax', 'us10y_real', 'reserves'];

export function defaultItemRef(d: DefaultItem, reg: Registry): ItemRef {
  if (d.source === 'series') return { ...d, key: seriesKey(d.instrumentId, d.field, d.freq) };
  const def = reg.byId.get(d.studyId);
  // The catalogue's placement and default params, with the params given here on top.
  const params = { ...(def ? defaultParams(def) : {}), ...(d.params ?? {}) };
  const placement = def?.placement ?? d.placement;
  return { key: studyKey(d.studyId, params), source: 'study', studyId: d.studyId, placement, params };
}

export function defaultWorkspace(reg: Registry, id = 'macro', name = 'Macro liquidity', spec: readonly DefaultItem[] = DEFAULT_ITEMS): WorkspaceDoc {
  const items: ItemRef[] = [];
  for (const d of spec) {
    const ref = defaultItemRef(d, reg);
    if (!items.some((i) => i.key === ref.key)) items.push(ref);
  }
  const firstLens = items.find((i) => i.placement === 'lens');
  return {
    version: WORKSPACE_VERSION,
    id,
    name,
    items,
    lensTab: firstLens?.key ?? null,
    selection: null,
    watchlist: [...DEFAULT_WATCHLIST],
    layout: { bottomTab: 'tests', paneStretch: {} },
  };
}

/** Display name: the catalogue's name, else the id in words ("regime_shading" -> "Regime shading"). */
export function studyName(reg: Registry | null, studyId: string): string {
  const n = reg?.byId.get(studyId)?.name;
  return studyDisplayName(studyId, n ? labelWords(n) : undefined);
}

// ---------- parsing (localStorage is untrusted input: an old version, a hand edit, another tab) ----------

const PLACEMENT_SET = new Set<Placement>(['pane', 'overlay', 'lens', 'test']);
const FIELDS = new Set<Field>(['price', 'return', 'level', 'yield', 'volume', 'liquidity']);
const FREQS = new Set<Freq>(['1h', '1d', '1w']);

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseParams(v: unknown): Record<string, string | number> | null {
  if (!isObj(v)) return null;
  const out: Record<string, string | number> = {};
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x))) out[k] = x;
    else return null;
  }
  return out;
}

function parseItem(v: unknown): ItemRef | null {
  if (!isObj(v) || typeof v.key !== 'string' || !v.key) return null;
  if (v.source === 'series') {
    if (typeof v.instrumentId !== 'string' || !FIELDS.has(v.field as Field) || !FREQS.has(v.freq as Freq)) return null;
    return { key: v.key, source: 'series', placement: 'pane', instrumentId: v.instrumentId, field: v.field as Field, freq: v.freq as Freq };
  }
  if (v.source === 'study') {
    const params = parseParams(v.params);
    if (typeof v.studyId !== 'string' || !PLACEMENT_SET.has(v.placement as Placement) || !params) return null;
    // Saved by the earlier Macro starter: regime shading over BTC, US10Y real and weekly reserves, which the API
    // refuses (46 aligned observations, 90 needed). Read it as shading on BTC daily volatility.
    if (v.studyId === 'regime_shading' && typeof params.series === 'string') {
      const fixed = { y: 'btc' };
      return { key: studyKey('regime_shading', fixed), source: 'study', studyId: 'regime_shading', placement: v.placement as Placement, params: fixed };
    }
    const ref: StudyRef = { key: v.key, source: 'study', studyId: v.studyId, placement: v.placement as Placement, params };
    if (typeof v.target === 'string') ref.target = v.target;
    return ref;
  }
  return null;
}

/** A valid document from stored JSON, or null. Bad items are dropped, not fatal. */
export function parseWorkspace(raw: unknown): WorkspaceDoc | null {
  let v = raw;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!isObj(v) || v.version !== WORKSPACE_VERSION || typeof v.id !== 'string' || !Array.isArray(v.items)) return null;
  const seen = new Set<string>();
  const items: ItemRef[] = [];
  for (const it of v.items) {
    const ref = parseItem(it);
    if (ref && !seen.has(ref.key)) {
      seen.add(ref.key);
      items.push(ref);
    }
  }
  let selection: WorkspaceDoc['selection'] = null;
  if (isObj(v.selection) && Number.isFinite(v.selection.from) && Number.isFinite(v.selection.to)) {
    const a = v.selection.from as number;
    const b = v.selection.to as number;
    if (a !== b) selection = { from: Math.min(a, b), to: Math.max(a, b) };
  }
  const layout = isObj(v.layout) ? v.layout : {};
  const bottomTab = BOTTOM_TABS.includes(layout.bottomTab as BottomTab) ? (layout.bottomTab as BottomTab) : 'tests';
  const paneStretch: Record<string, number> = {};
  if (isObj(layout.paneStretch))
    for (const [k, x] of Object.entries(layout.paneStretch)) if (typeof x === 'number' && x > 0 && Number.isFinite(x)) paneStretch[k] = x;
  const lensTab = typeof v.lensTab === 'string' && seen.has(v.lensTab) ? v.lensTab : null;
  // Saved before the watchlist existed: start with the default one.
  const watchlist = Array.isArray(v.watchlist)
    ? [...new Set(v.watchlist.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 64))]
    : [...DEFAULT_WATCHLIST];
  const centerView = CENTER_VIEWS.includes(layout.centerView as CenterView) ? (layout.centerView as CenterView) : undefined;
  const model = v.model === 'weekend_gap' ? ('weekend_gap' as const) : undefined;
  const terms = Array.isArray(v.terms) ? [...new Set(v.terms.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 64))] : [];
  const formulaTerms = Array.isArray(v.formulaTerms) ? v.formulaTerms.filter(isFormulaTerm).slice(0, MAX_FORMULA_TERMS) : [];
  return {
    version: WORKSPACE_VERSION,
    id: v.id,
    name: typeof v.name === 'string' ? v.name : v.id,
    items,
    lensTab,
    selection,
    watchlist,
    ...(terms.length ? { terms } : {}),
    ...(formulaTerms.length ? { formulaTerms } : {}),
    ...(model ? { model } : {}),
    layout: { ...(centerView ? { centerView } : {}), bottomTab, paneStretch },
  };
}

/**
 * Fix a dangling lens tab or overlay target. Studies missing from the catalogue are kept: POST /studies/run may
 * still serve them, and if it does not, the item shows the API's error instead of silently disappearing.
 */
export function reconcile(doc: WorkspaceDoc): WorkspaceDoc {
  const items = doc.items;
  const paneKeys = new Set(items.filter((i) => i.placement === 'pane').map((i) => i.key));
  const fixed = items.map((i) => (i.source === 'study' && i.target && !paneKeys.has(i.target) ? { ...i, target: undefined } : i));
  const lensKeys = fixed.filter((i) => i.placement === 'lens').map((i) => i.key);
  const lensTab = doc.lensTab && lensKeys.includes(doc.lensTab) ? doc.lensTab : (lensKeys[0] ?? null);
  return { ...doc, items: fixed, lensTab };
}

// ---------- edits ----------

export type WorkspaceAction =
  | { type: 'add'; ref: ItemRef }
  | { type: 'remove'; key: string }
  | { type: 'select'; range: WorkspaceDoc['selection'] }
  | { type: 'lensTab'; key: string }
  | { type: 'bottomTab'; tab: BottomTab }
  | { type: 'centerView'; view: CenterView }
  /** Leave the workspace's fixed model and fit the toolbar's model instead. */
  | { type: 'clearModel' }
  | { type: 'paneStretch'; stretch: Record<string, number> }
  /** Change the instrument: Y (the studied series, and its price pane) and/or X (the driver). */
  | { type: 'instrument'; y?: string; x?: string }
  | { type: 'watch'; instrumentId: string; on: boolean }
  /** Add an extra model term (with its pane), or remove one (and its pane). */
  | { type: 'term'; add?: { instrumentId: string; pane: ItemRef }; remove?: string }
  /** Add a custom term (a formula under its own name), or remove one by id. */
  | { type: 'formulaTerm'; add?: { label: string; formula: string }; remove?: string }
  /** Estimation and regime settings for every item that takes them (v2 toolbar). */
  | { type: 'params'; set: { window?: string; maxlags?: number; state?: string; asset?: string } }
  | { type: 'reset'; doc: WorkspaceDoc };

export interface FormulaTerm {
  /** The term's id in the model request: custom1, custom2…, never a catalogue series id. */
  id: string;
  label: string;
  formula: string;
}

export const MAX_FORMULA_TERMS = 4;

function isFormulaTerm(x: unknown): x is FormulaTerm {
  if (!isObj(x)) return false;
  const t = x as Record<string, unknown>;
  return (
    typeof t.id === 'string' && /^custom\d+$/.test(t.id) &&
    typeof t.label === 'string' && t.label.length > 0 && t.label.length <= 60 &&
    typeof t.formula === 'string' && t.formula.length > 0 && t.formula.length <= 400
  );
}

function nextFormulaId(list: readonly FormulaTerm[]): string {
  let n = 1;
  while (list.some((t) => t.id === `custom${n}`)) n++;
  return `custom${n}`;
}

export function workspaceReducer(doc: WorkspaceDoc, a: WorkspaceAction): WorkspaceDoc {
  switch (a.type) {
    case 'add': {
      if (doc.items.some((i) => i.key === a.ref.key)) {
        return a.ref.placement === 'lens' ? { ...doc, lensTab: a.ref.key } : doc;
      }
      return { ...doc, items: [...doc.items, a.ref], lensTab: a.ref.placement === 'lens' ? a.ref.key : doc.lensTab };
    }
    case 'remove': {
      const items = doc.items
        .filter((i) => i.key !== a.key)
        .map((i) => (i.source === 'study' && i.target === a.key ? { ...i, target: undefined } : i));
      let lensTab = doc.lensTab;
      if (lensTab === a.key) {
        const lenses = doc.items.filter((i) => i.placement === 'lens');
        const idx = lenses.findIndex((i) => i.key === a.key);
        const next = lenses[idx + 1] ?? lenses[idx - 1];
        lensTab = next && next.key !== a.key ? next.key : null;
      }
      const paneStretch = { ...doc.layout.paneStretch };
      delete paneStretch[a.key];
      return { ...doc, items, lensTab, layout: { ...doc.layout, paneStretch } };
    }
    case 'select':
      return { ...doc, selection: a.range };
    case 'lensTab':
      return doc.items.some((i) => i.key === a.key && i.placement === 'lens') ? { ...doc, lensTab: a.key } : doc;
    case 'bottomTab':
      return { ...doc, layout: { ...doc.layout, bottomTab: a.tab } };
    case 'centerView':
      return { ...doc, layout: { ...doc.layout, centerView: a.view } };
    case 'clearModel': {
      const { model: _drop, ...rest } = doc; // eslint-disable-line @typescript-eslint/no-unused-vars
      return rest;
    }
    case 'formulaTerm': {
      const list = doc.formulaTerms ?? [];
      if (a.add) {
        const label = a.add.label.trim();
        const formula = a.add.formula.trim();
        if (!label || !formula || list.length >= MAX_FORMULA_TERMS || list.some((t) => t.formula === formula && t.label === label)) return doc;
        return { ...doc, formulaTerms: [...list, { id: nextFormulaId(list), label, formula }] };
      }
      if (a.remove) {
        const rest = list.filter((t) => t.id !== a.remove);
        const { formulaTerms: _drop, ...without } = doc; // eslint-disable-line @typescript-eslint/no-unused-vars
        return rest.length ? { ...doc, formulaTerms: rest } : without;
      }
      return doc;
    }
    case 'paneStretch':
      return { ...doc, layout: { ...doc.layout, paneStretch: { ...doc.layout.paneStretch, ...a.stretch } } };
    case 'instrument':
      return changeInstrument(doc, a.y, a.x);
    case 'watch': {
      const has = doc.watchlist.includes(a.instrumentId);
      if (a.on === has) return doc;
      return { ...doc, watchlist: a.on ? [...doc.watchlist, a.instrumentId] : doc.watchlist.filter((x) => x !== a.instrumentId) };
    }
    case 'term': {
      const terms = doc.terms ?? [];
      if (a.add) {
        if (terms.includes(a.add.instrumentId)) return doc;
        const items = doc.items.some((i) => i.key === a.add!.pane.key) ? doc.items : [...doc.items, a.add.pane];
        return { ...doc, terms: [...terms, a.add.instrumentId], items };
      }
      if (a.remove) {
        const id = a.remove;
        return {
          ...doc,
          terms: terms.filter((t) => t !== id),
          items: doc.items.filter((i) => !(i.source === 'series' && i.instrumentId === id && i.placement === 'pane')),
        };
      }
      return doc;
    }
    case 'params': {
      const { items, renamed } = applyParams(doc.items, a.set, studyKey);
      const paneStretch: Record<string, number> = {};
      for (const [k, v] of Object.entries(doc.layout.paneStretch)) paneStretch[renamed.get(k) ?? k] = v;
      return { ...doc, items, lensTab: doc.lensTab ? (renamed.get(doc.lensTab) ?? doc.lensTab) : null, layout: { ...doc.layout, paneStretch } };
    }
    case 'reset':
      return a.doc;
  }
}

/** The workspace's current Y and X: from the first study that has them. */
export function currentPair(doc: Pick<WorkspaceDoc, 'items'>): { y: string | null; x: string | null } {
  let y: string | null = null;
  let x: string | null = null;
  for (const i of doc.items) {
    if (i.source !== 'study') continue;
    if (y == null && i.params.y != null) y = String(i.params.y);
    if (x == null && i.params.x != null) x = String(i.params.x);
  }
  return { y, x };
}

function changeInstrument(doc: WorkspaceDoc, y?: string, x?: string): WorkspaceDoc {
  const cur = currentPair(doc);
  const renamed = new Map<string, string>();
  const items: ItemRef[] = [];
  for (const i of doc.items) {
    let next: ItemRef = i;
    if (i.source === 'study') {
      const params = { ...i.params };
      if (y && params.y != null) params.y = y;
      if (x && params.x != null) params.x = x;
      next = { ...i, params, key: studyKey(i.studyId, params) };
    } else if (y && cur.y && i.instrumentId === cur.y) {
      next = { ...i, instrumentId: y, key: seriesKey(y, i.field, i.freq) };
    }
    renamed.set(i.key, next.key);
    if (!items.some((k) => k.key === next.key)) items.push(next);
  }
  const fixed = items.map((i) => (i.source === 'study' && i.target ? { ...i, target: renamed.get(i.target) ?? i.target } : i));
  const paneStretch: Record<string, number> = {};
  for (const [k, v] of Object.entries(doc.layout.paneStretch)) paneStretch[renamed.get(k) ?? k] = v;
  return {
    ...doc,
    items: fixed,
    lensTab: doc.lensTab ? (renamed.get(doc.lensTab) ?? doc.lensTab) : null,
    layout: { ...doc.layout, paneStretch },
  };
}

export function storageKey(id: string): string {
  return `lattice.workspace.v${WORKSPACE_VERSION}.${id}`;
}
