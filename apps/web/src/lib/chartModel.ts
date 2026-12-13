// Turns pane and overlay StudyResults into a stacked-pane chart model (BL-04).
// Pure data in, pure data out: the chart component only draws what this returns.
import type { OverlayPayload, PaneLine, PanePayload, Point, Provenance, Series } from '@contracts';
import type { Cadence } from './freshness';
import { CATEGORICAL } from './theme';
import { isoToSec, type Sec } from './time';

export interface ChartPoint {
  time: Sec;
  value: number;
}

export type Scale = 'left' | 'right';

export interface ChartLine {
  key: string;
  name: string;
  points: ChartPoint[];
  band?: { lo: ChartPoint[]; hi: ChartPoint[] };
  scale: Scale;
  color: string;
  role: 'primary' | 'compare';
  /** Where the line's numbers come from (TR-01) and the rhythm they should update at (TR-02). */
  provenance: Provenance[];
  cadence?: Cadence;
  /** A second estimate shown only in the crosshair readout, never drawn (the regime's smoothed probability). */
  companion?: { name: string; points: ChartPoint[] };
}

export interface ChartShade {
  from: Sec;
  to: Sec;
  state: 'calm' | 'normal' | 'stressed';
  probability?: number;
}

export interface ChartMarker {
  time: Sec;
  label: string;
  kind: 'event' | 'break';
}

export interface ChartPane {
  id: string;
  title: string;
  lines: ChartLine[];
  refLines: { value: number; label: string }[];
  shading: ChartShade[];
  markers: ChartMarker[];
  /** Study ids drawn in this pane, pane first then overlays. */
  studyIds: string[];
  /** What the pane's one axis measures; panes of the same unit are merged into one. */
  unit: string;
  /** Prices of different assets: each line is drawn rebased to 100 at the start of the visible range. */
  rebase?: boolean;
  /** Ids of the panes merged into this one (overlays may target any of them). */
  memberIds: string[];
}

export interface PaneSource {
  id: string;
  studyId: string;
  payload: PanePayload;
  provenance?: Provenance[];
  cadence?: Cadence;
  /** The unit of the pane's values. Same unit → one pane and one axis; omitted → a pane of its own. */
  unit?: string;
}

export interface OverlaySource {
  studyId: string;
  payload: OverlayPayload;
  /** Pane id to draw on; defaults to the first pane. */
  target?: string;
  provenance?: Provenance[];
}

export const PRIMARY_COLORS = [CATEGORICAL[0], CATEGORICAL[2], CATEGORICAL[3], 'var(--muted)', 'var(--chart-axis)'];
export const COMPARE_COLOR = CATEGORICAL[1];

/** Ascending, unique times, finite values only (Lightweight Charts rejects anything else). Last value wins on duplicate times. */
export function toPoints(points: readonly Point[] | null | undefined): ChartPoint[] {
  if (!points) return [];
  const byTime = new Map<Sec, number>();
  for (const p of points) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const [t, v] = p;
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    let sec: Sec;
    try {
      sec = isoToSec(t);
    } catch {
      continue;
    }
    byTime.set(sec, v);
  }
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time, value }));
}

function toLine(l: PaneLine, key: string, color: string, role: ChartLine['role'], scale: Scale): Omit<ChartLine, 'provenance' | 'cadence'> {
  const line: Omit<ChartLine, 'provenance' | 'cadence'> = { key, name: l.name, points: toPoints(l.points), scale, color, role };
  if (l.band) {
    const lo = toPoints(l.band.lo);
    const hi = toPoints(l.band.hi);
    if (lo.length && hi.length) line.band = { lo, hi };
  }
  return line;
}

/** Correlations are unitless and comparable across pairs and windows: they share one pane. */
const UNITLESS_STUDY: Record<string, string> = { rolling_corr: 'ρ', rolling_corr_multi: 'ρ' };

/** The unit a raw series is measured in, as far as the field tells it. Levels of different instruments are not comparable. */
export function seriesUnit(s: Pick<Series, 'instrumentId' | 'field'>): string {
  if (s.field === 'price') return 'price';
  if (s.field === 'return' || s.field === 'yield') return '%';
  return `${s.field}:${s.instrumentId}`;
}

/**
 * One pane per unit, one axis per pane (v2): sources of the same unit share a pane, in the order they first
 * appear; different units get separate panes; no second y-axis ever. Prices of different assets are marked to be
 * rebased to 100. Each line keeps its colour by its position among the lines, which does not change with merging.
 */
export function buildChartModel(panes: readonly PaneSource[], overlays: readonly OverlaySource[] = []): ChartPane[] {
  const model: ChartPane[] = [];
  const byUnit = new Map<string, ChartPane>();
  for (const src of panes) {
    const unit = src.unit ?? UNITLESS_STUDY[src.studyId] ?? `pane:${src.id}`;
    const own = src.payload.lines.filter((l) => l.axis !== 'left');
    // A payload that asks for a second axis is a second unit: its left-axis lines get a pane of their own.
    const left = src.payload.lines.filter((l) => l.axis === 'left');
    const groups: { unit: string; id: string; title: string; lines: PaneLine[] }[] = [{ unit, id: src.id, title: src.payload.title, lines: own }];
    if (left.length) groups.push({ unit: `${unit}:left`, id: `${src.id}:left`, title: left.map((l) => l.name).join(', '), lines: left });
    for (const g of groups) {
      if (!g.lines.length) continue;
      let pane = byUnit.get(g.unit);
      if (!pane) {
        pane = { id: g.id, title: g.title, lines: [], refLines: [], shading: [], markers: [], studyIds: [], unit: g.unit, memberIds: [] };
        byUnit.set(g.unit, pane);
        model.push(pane);
      } else if (!pane.title.split(' · ').includes(g.title)) pane.title = `${pane.title} · ${g.title}`;
      pane.memberIds.push(g.id);
      if (!pane.studyIds.includes(src.studyId)) pane.studyIds.push(src.studyId);
      for (const l of g.lines) {
        const i = pane.lines.length;
        pane.lines.push({
          ...toLine(l, `${g.id}:${i}`, PRIMARY_COLORS[i % PRIMARY_COLORS.length], 'primary', 'right'),
          provenance: src.provenance ?? [],
          cadence: src.cadence,
        });
      }
      for (const r of src.payload.refLines ?? [])
        if (g.id === src.id && Number.isFinite(r.value) && !pane.refLines.some((x) => x.value === r.value)) pane.refLines.push(r);
    }
  }
  for (const pane of model)
    if (pane.unit === 'price' && pane.lines.length > 1) {
      pane.rebase = true;
      pane.title = `Prices, rebased to 100 at the start of the view: ${pane.lines.map((l) => l.name).join(', ')}`;
    }

  for (const ov of overlays) {
    const pane = (ov.target && model.find((p) => p.memberIds.includes(ov.target!))) || model[0];
    if (!pane) continue;
    pane.studyIds.push(ov.studyId);
    const p = ov.payload;
    for (const s of p.shading ?? []) {
      try {
        const from = isoToSec(s.from);
        const to = isoToSec(s.to);
        pane.shading.push({ from: Math.min(from, to), to: Math.max(from, to), state: s.state, probability: s.probability ?? undefined });
      } catch {
        /* skip a malformed span */
      }
    }
    for (const m of p.markers ?? []) {
      try {
        pane.markers.push({ time: isoToSec(m.t), label: m.label, kind: m.kind });
      } catch {
        /* skip */
      }
    }
    const regime = ov.studyId === 'regime_shading' ? stressedRealTime(p.lines ?? []) : null;
    const compare = regime ? [regime.line] : (p.lines ?? []);
    if (compare.length) {
      // Compared series have no stated unit: a pane of their own under the target, never a second axis on it.
      const id = `${pane.id}:cmp:${ov.studyId}`;
      model.splice(model.indexOf(pane) + 1, 0, {
        id,
        title: compare.map((l) => l.name).join(', '),
        lines: compare.map((l, i) => ({
          ...toLine(l, `${id}:${i}`, COMPARE_COLOR, 'compare', 'right'),
          provenance: ov.provenance ?? [],
          ...(regime?.smoothed ? { companion: { name: 'smoothed', points: toLine(regime.smoothed, `${id}:s`, COMPARE_COLOR, 'compare', 'right').points } } : {}),
        })),
        refLines: [],
        shading: [],
        markers: [],
        studyIds: [ov.studyId],
        unit: `cmp:${id}`,
        memberIds: [id],
      });
    }
  }

  for (const pane of model) {
    pane.shading.sort((a, b) => a.from - b.from);
    pane.markers.sort((a, b) => a.time - b.time);
    pane.lines = pane.lines.filter((l) => l.points.length > 0);
  }
  return model.filter((p) => p.lines.length > 0);
}

/**
 * The regime study's lines reduced to one: the stressed state's real-time (filtered) probability, named in words,
 * with its smoothed probability kept only for the readout. Null when the API sent no filtered stressed line.
 */
export function stressedRealTime(lines: readonly PaneLine[]): { line: PaneLine; smoothed: PaneLine | null } | null {
  const filtered = lines.find((l) => /^stressed\b.*\(filtered\)$/i.test(l.name));
  if (!filtered) return null;
  const smoothed = lines.find((l) => /^stressed\b.*\(smoothed\)$/i.test(l.name)) ?? null;
  return { line: { ...filtered, name: 'Stressed state, real-time probability' }, smoothed };
}

/** All times on the shared axis, ascending and unique: the chart's logical index maps into this array. */
export function unionTimes(model: readonly ChartPane[]): Sec[] {
  const set = new Set<Sec>();
  for (const pane of model)
    for (const l of pane.lines) {
      for (const p of l.points) set.add(p.time);
      if (l.band) for (const p of [...l.band.lo, ...l.band.hi]) set.add(p.time);
    }
  return [...set].sort((a, b) => a - b);
}

/** Exact-time lookup (points are sorted). Null when the line has no value at t. */
export function valueAt(points: readonly ChartPoint[], t: Sec): number | null {
  let lo = 0;
  let hi = points.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const pt = points[mid].time;
    if (pt === t) return points[mid].value;
    if (pt < t) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

/** Last value at or before t, for a legend that should not blank out on gaps (weekly series on a daily axis). */
export function valueAtOrBefore(points: readonly ChartPoint[], t: Sec): ChartPoint | null {
  let lo = 0;
  let hi = points.length - 1;
  let best: ChartPoint | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].time <= t) {
      best = points[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** Break markers from every pane: drawn as vertical lines through all panes. */
export function allBreaks(model: readonly ChartPane[]): ChartMarker[] {
  return model.flatMap((p) => p.markers.filter((m) => m.kind === 'break'));
}

/** A raw Series as a pane (e.g. the BTC price pane), keeping the series' own field in the title. */
export function seriesToPane(s: Series, symbol?: string): PaneSource {
  return {
    id: `series:${s.instrumentId}:${s.field}:${s.freq}`,
    studyId: 'level',
    unit: seriesUnit(s),
    payload: {
      kind: 'pane',
      title: `${symbol ?? s.instrumentId} · ${s.field} · ${s.freq}`,
      lines: [{ name: symbol ?? s.instrumentId, points: s.points }],
    },
  };
}
