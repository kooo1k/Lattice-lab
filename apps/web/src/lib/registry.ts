// Client-side study registry (BL-01): the catalogue from GET /studies, and how a StudyResult is placed and described.
import type {
  LensPayload,
  OverlayPayload,
  PanePayload,
  Placement,
  StudyDef,
  StudyResult,
  TestPayload,
} from '@contracts';
import { fmtNum, fmtP } from './format';

export const PLACEMENTS: readonly Placement[] = ['pane', 'overlay', 'lens', 'test'];

export const PLACEMENT_LABEL: Record<Placement, string> = {
  pane: 'Pane',
  overlay: 'Overlay',
  lens: 'Lens',
  test: 'Test',
};

export const PLACEMENT_HINT: Record<Placement, string> = {
  pane: 'stacks on the shared time axis',
  overlay: 'draws on an existing pane',
  lens: 'opens in the lens panel',
  test: 'lands in the Tests table',
};

export interface Registry {
  defs: StudyDef[];
  byId: Map<string, StudyDef>;
  byPlacement: Record<Placement, StudyDef[]>;
}

export function buildRegistry(defs: StudyDef[]): Registry {
  const byId = new Map<string, StudyDef>();
  const byPlacement: Record<Placement, StudyDef[]> = { pane: [], overlay: [], lens: [], test: [] };
  for (const d of defs) {
    if (byId.has(d.id)) continue; // first definition wins
    byId.set(d.id, d);
    (byPlacement[d.placement] ?? (byPlacement[d.placement] = [])).push(d);
  }
  return { defs: [...byId.values()], byId, byPlacement };
}

/** Where the screen starts differently from the catalogue: rolling correlations over 30 and 90 days (v2 design). */
export const SCREEN_DEFAULTS: Record<string, Record<string, string | number>> = {
  rolling_corr_multi: { window: '30D,90D' },
};

/** Params for a run, from each input's default (the screen's own default where it has one). */
export function defaultParams(def: StudyDef): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const inp of def.inputs) {
    if (inp.default != null) out[inp.name] = inp.default;
  }
  return { ...out, ...SCREEN_DEFAULTS[def.id] };
}

export type Kind = StudyResult['payload']['kind'];

export function isPane(r: StudyResult): r is StudyResult & { payload: PanePayload } {
  return r.payload.kind === 'pane';
}
export function isOverlay(r: StudyResult): r is StudyResult & { payload: OverlayPayload } {
  return r.payload.kind === 'overlay';
}
export function isLens(r: StudyResult): r is StudyResult & { payload: LensPayload } {
  return r.payload.kind === 'lens';
}
export function isTest(r: StudyResult): r is StudyResult & { payload: TestPayload } {
  return r.payload.kind === 'test';
}

export interface SplitResults {
  panes: (StudyResult & { payload: PanePayload })[];
  overlays: (StudyResult & { payload: OverlayPayload })[];
  lenses: (StudyResult & { payload: LensPayload })[];
  tests: (StudyResult & { payload: TestPayload })[];
  unknown: StudyResult[];
}

/** Sort results by `payload.kind` (the server's placement, which may differ from the catalogue's). */
export function splitResults(results: StudyResult[]): SplitResults {
  const out: SplitResults = { panes: [], overlays: [], lenses: [], tests: [], unknown: [] };
  for (const r of results) {
    if (isPane(r)) out.panes.push(r);
    else if (isOverlay(r)) out.overlays.push(r);
    else if (isLens(r)) out.lenses.push(r);
    else if (isTest(r)) out.tests.push(r);
    else out.unknown.push(r);
  }
  return out;
}

function len(v: unknown): number {
  return Array.isArray(v) ? v.length : 0;
}

/** A one-line, honest description of what a lens payload holds (shape per contracts/ts/index.ts). */
export function describeLens(p: LensPayload): string {
  const d = p.data ?? {};
  switch (p.lens) {
    case 'scatter': {
      const pts = (d.points as { group?: string }[] | undefined) ?? [];
      const groups = [...new Set(pts.map((x) => x.group).filter(Boolean))];
      return `${pts.length} points${groups.length ? ` · groups ${groups.join(', ')}` : ''} · ${len(d.fits)} fit lines`;
    }
    case 'distribution':
      return `${len(d.bins)} bins · ${len(d.fits)} fitted densities · ${len(d.markers)} markers`;
    case 'surface3d':
      return `${len(d.y)} windows × ${len(d.x)} dates`;
    case 'eigen':
      return `${len(d.eigenvalues)} eigenvalues · noise edge ${d.mpEdge ?? '—'}`;
    case 'heatmap':
      return `${len(d.labels)} × ${len(d.labels)} matrix`;
    case 'fan':
      return `${len(d.t)} steps · 5–95% bands`;
    case 'leadlag':
      return `${len(d.lags)} lags · band ±${d.band ?? '—'}`;
    case 'table':
      return `${len(d.rows)} rows × ${len(d.columns)} columns`;
    default:
      return 'lens';
  }
}

export function describePayload(r: StudyResult): string {
  const p = r.payload;
  switch (p.kind) {
    case 'pane':
      return `${p.lines.length} line${p.lines.length === 1 ? '' : 's'} · ${p.lines[0]?.points.length ?? 0} points`;
    case 'overlay': {
      const parts: string[] = [];
      if (p.shading?.length) parts.push(`${p.shading.length} regime spans`);
      if (p.markers?.length) parts.push(`${p.markers.length} markers`);
      if (p.lines?.length) parts.push(`${p.lines.length} compared series`);
      return parts.join(' · ') || 'empty overlay';
    }
    case 'lens':
      return `${p.lens} · ${describeLens(p)}`;
    case 'test':
      return `${p.statistic.name} ${fmtNum(p.statistic.value)}${p.p != null ? ` · p ${fmtP(p.p)}` : ''}`;
    default:
      return 'unknown payload';
  }
}
