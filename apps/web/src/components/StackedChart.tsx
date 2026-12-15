'use client';

// Stacked-pane chart engine (BL-04) on TradingView Lightweight Charts v5:
// panes on one shared time axis, one crosshair across all panes, drag to select a range (double-click clears).
// Overlays: regime shading, break and event markers, compared series on a right axis, CI bands.
import { provenanceTitle, worstFreshness } from '@/lib/freshness';
import { marks } from '@/lib/density';
import {
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  LineSeries,
  LineStyle,
  type IChartApi,
  type IPanePrimitive,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type ISeriesApi,
  type ISeriesPrimitive,
  type PaneAttachedParameter,
  type SeriesAttachedParameter,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { allBreaks, unionTimes, valueAtOrBefore, type ChartLine, type ChartPane, type ChartPoint } from '@/lib/chartModel';
import { fmtNum } from '@/lib/format';
import { formatDay, nearestIndex, type Sec } from '@/lib/time';
import { resolveColor, withAlpha } from '@/lib/theme';
import { useThemeMode } from '@/lib/themeMode';

import { EventOverlay } from './EventMarkers';
import { useSnapshotMode } from './SnapshotStamp';
import { placeEvents } from '@/lib/events';
import type { MacroEvent } from '@/lib/api';
export interface SelectedRange {
  from: Sec;
  to: Sec;
}

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

/** The chart's colours from the theme tokens, resolved for the canvas when the chart is built. */
function themeColors() {
  const r = resolveColor;
  return {
    bg: r('var(--chart-surface)'),
    grid: r('var(--chart-grid)'),
    border: r('var(--border)'),
    axis: r('var(--chart-axis)'),
    text: r('var(--chart-tick)'),
    crosshair: r('var(--chart-crosshair)'),
    select: r('var(--chart-select)'),
    selectEdge: r('var(--chart-select-edge)'),
    brk: r('var(--chart-highlight)'),
    event: r('var(--chart-tick)'),
    regime: {
      calm: r('var(--chart-shade-calm)'),
      normal: 'transparent',
      stressed: r('var(--chart-shade)'),
    } as Record<string, string>,
    regimeLabel: { calm: r('var(--accent-text)'), normal: r('var(--muted)'), stressed: r('var(--warning)') } as Record<string, string>,
  };
}
let C = themeColors();

const ts = (t: Sec) => t as UTCTimestamp;

interface VBand {
  from: Sec;
  to: Sec;
  fill: string;
  label?: string;
  labelColor?: string;
}
interface VLine {
  t: Sec;
  color: string;
  dash?: number[];
}

/** Vertical bands and lines in time coordinates, drawn under the series of one pane. */
class TimeBandsPrimitive implements IPanePrimitive<Time> {
  private chart: IChartApi | null = null;
  private requestUpdate: (() => void) | null = null;
  private staticBands: VBand[] = [];
  private staticLines: VLine[] = [];
  private selection: SelectedRange | null = null;

  constructor(private readonly times: readonly Sec[]) {}

  attached(p: PaneAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.requestUpdate = p.requestUpdate;
  }
  detached() {
    this.chart = null;
    this.requestUpdate = null;
  }
  setStatic(bands: VBand[], lines: VLine[]) {
    this.staticBands = bands;
    this.staticLines = lines;
    this.requestUpdate?.();
  }
  setSelection(sel: SelectedRange | null) {
    this.selection = sel;
    this.requestUpdate?.();
  }

  /** x for a time, snapped to the nearest bar; null when the time is outside the data. */
  private x(t: Sec, clamp = false): number | null {
    const times = this.times;
    if (!this.chart || times.length === 0) return null;
    if (!clamp && (t < times[0] || t > times[times.length - 1])) return null;
    const i = nearestIndex(times, t);
    return this.chart.timeScale().timeToCoordinate(ts(times[i]));
  }

  private readonly renderer: IPrimitivePaneRenderer = {
    draw: (target: DrawTarget) => {
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
        const h = mediaSize.height;
        const first = this.times[0];
        const last = this.times[this.times.length - 1];
        const bands = [...this.staticBands];
        if (this.selection) bands.push({ from: this.selection.from, to: this.selection.to, fill: C.select });
        // A label is drawn only where it fits inside its own span and clear of the previous label, so dozens of
        // short regimes shade the pane without a pile of overlapping text (every span keeps its fill).
        let labelEnd = -Infinity;
        ctx.font = '10.5px Inter, system-ui, sans-serif';
        for (const b of bands) {
          if (b.to < first || b.from > last) continue;
          const x0 = this.x(Math.max(b.from, first), true);
          const x1 = this.x(Math.min(b.to, last), true);
          if (x0 == null || x1 == null) continue;
          ctx.fillStyle = b.fill;
          ctx.fillRect(Math.min(x0, x1), 0, Math.max(1, Math.abs(x1 - x0)), h);
          if (b.label) {
            const left = Math.min(x0, x1) + 4;
            const w = ctx.measureText(b.label).width;
            if (left + w <= Math.max(x0, x1) - 2 && left >= labelEnd + 8) {
              ctx.fillStyle = b.labelColor ?? C.text;
              // Top of the pane, under the legend line; the bottom-left corner holds the TradingView attribution.
              ctx.fillText(b.label, left, 32);
              labelEnd = left + w;
            }
          }
        }
        const lines = [...this.staticLines];
        if (this.selection) {
          lines.push({ t: this.selection.from, color: C.selectEdge }, { t: this.selection.to, color: C.selectEdge });
        }
        for (const l of lines) {
          const x = this.x(l.t);
          if (x == null) continue;
          ctx.save();
          ctx.strokeStyle = l.color;
          ctx.lineWidth = 1;
          if (l.dash) ctx.setLineDash(l.dash);
          ctx.beginPath();
          ctx.moveTo(Math.round(x) + 0.5, 0);
          ctx.lineTo(Math.round(x) + 0.5, h);
          ctx.stroke();
          ctx.restore();
        }
      });
    },
  };
  private readonly view: IPrimitivePaneView = { zOrder: () => 'bottom', renderer: () => this.renderer };
  paneViews() {
    return [this.view];
  }
}

/** Fills the area between a line's lower and upper band (confidence interval). */
class BandFillPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<'Line'> | null = null;

  constructor(
    private readonly lo: readonly ChartPoint[],
    private readonly hi: readonly ChartPoint[],
    private readonly fill: string,
  ) {}

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<'Line'>;
  }
  detached() {
    this.chart = null;
    this.series = null;
  }

  private readonly renderer: IPrimitivePaneRenderer = {
    draw: (target: DrawTarget) => {
      const chart = this.chart;
      const series = this.series;
      if (!chart || !series) return;
      const tsc = chart.timeScale();
      const map = (pts: readonly ChartPoint[]) => {
        const out: [number, number][] = [];
        for (const p of pts) {
          const x = tsc.timeToCoordinate(ts(p.time));
          const y = series.priceToCoordinate(p.value);
          if (x != null && y != null) out.push([x, y]);
        }
        return out;
      };
      const top = map(this.hi);
      const bot = map(this.lo).reverse();
      if (top.length < 2 || bot.length < 2) return;
      target.useMediaCoordinateSpace(({ context: ctx }) => {
        ctx.beginPath();
        top.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        bot.forEach(([x, y]) => ctx.lineTo(x, y));
        ctx.closePath();
        ctx.fillStyle = this.fill;
        ctx.fill();
      });
    },
  };
  private readonly view: IPrimitivePaneView = { zOrder: () => 'bottom', renderer: () => this.renderer };
  paneViews() {
    return [this.view];
  }
}


function precisionFor(line: ChartLine): number {
  let max = 0;
  for (const p of line.points) max = Math.max(max, Math.abs(p.value));
  return max >= 1000 ? 0 : max >= 10 ? 2 : max >= 1 ? 3 : 4;
}

interface Legend {
  id: string;
  top: number;
}

export function StackedChart({
  panes,
  selection = null,
  onSelect,
  onHover,
  stretch,
  onStretchChange,
  height,
  events,
}: {
  panes: ChartPane[];
  selection?: SelectedRange | null;
  onSelect?: (range: SelectedRange | null) => void;
  onHover?: (t: Sec | null) => void;
  /** Saved relative pane heights by pane id (BL-02). */
  stretch?: Record<string, number>;
  /** Called after the user drags a pane separator, with every pane's relative height. */
  onStretchChange?: (stretch: Record<string, number>) => void;
  /** Fixed height in px; omit to fill the parent. */
  height?: number;
  /** The API's macro releases and the switched-on types, marked at the bar that holds each release. */
  events?: { all: MacroEvent[]; on: ReadonlySet<string> } | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const primitivesRef = useRef<TimeBandsPrimitive[]>([]);
  const onSelectRef = useRef(onSelect);
  const onHoverRef = useRef(onHover);
  const selectionRef = useRef(selection);
  const stretchRef = useRef(stretch);
  const onStretchRef = useRef(onStretchChange);
  stretchRef.current = stretch;
  onStretchRef.current = onStretchChange;
  onSelectRef.current = onSelect;
  onHoverRef.current = onHover;
  selectionRef.current = selection;

  const [hoverT, setHoverT] = useState<Sec | null>(null);
  const [legends, setLegends] = useState<Legend[]>([]);
  /** Rebased panes: each line's value at the start of the visible range, which is drawn as 100. */
  const [bases, setBases] = useState<Record<string, number>>({});
  const [dragging, setDragging] = useState(false);

  const times = useMemo(() => unionTimes(panes), [panes]);
  // A theme change rebuilds the chart with the new colours.
  const mode = useThemeMode();

  // Build the chart whenever the pane model changes.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || panes.length === 0) return;
    C = themeColors();

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: C.bg },
        textColor: C.text,
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: 11,
        // No logo on the plot; the status bar credits TradingView Lightweight Charts with a link.
        attributionLogo: false,
        panes: { separatorColor: C.border, separatorHoverColor: C.axis, enableResize: true },
      },
      grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: C.crosshair, width: 1, style: LineStyle.Solid, labelBackgroundColor: C.crosshair },
        horzLine: { color: C.axis, labelBackgroundColor: C.crosshair },
      },
      rightPriceScale: { borderColor: C.border, minimumWidth: 64 },
      leftPriceScale: { borderColor: C.border, visible: false },
      timeScale: { borderColor: C.border, rightOffset: 2 },
      localization: { timeFormatter: (t: Time) => formatDay(t as number) },
      // Dragging selects a range, so it must not pan. Wheel and axis drag still zoom and scroll.
      handleScroll: { pressedMouseMove: false, mouseWheel: true, horzTouchDrag: false, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    });
    chartRef.current = chart;

    const breaks = allBreaks(panes);
    const prims: TimeBandsPrimitive[] = [];
    const rebased: { line: ChartLine; series: ISeriesApi<'Line'>; base: number | null }[] = [];

    panes.forEach((pane, paneIndex) => {
      let first: ISeriesApi<'Line'> | null = null;
      for (const line of pane.lines) {
        const precision = pane.rebase ? 1 : precisionFor(line);
        const priceFormat = { type: 'price' as const, precision, minMove: 1 / 10 ** precision };
        if (line.band) {
          const bandColor = withAlpha(line.color, 0.35);
          for (const pts of [line.band.lo, line.band.hi]) {
            const s = chart.addSeries(
              LineSeries,
              {
                color: bandColor,
                lineWidth: 1,
                priceScaleId: line.scale,
                lastValueVisible: false,
                priceLineVisible: false,
                crosshairMarkerVisible: false,
                priceFormat,
              },
              paneIndex,
            );
            s.setData(pts.map((p) => ({ time: ts(p.time), value: p.value })));
          }
        }
        const series = chart.addSeries(
          LineSeries,
          {
            color: resolveColor(line.color),
            lineWidth: line.role === 'compare' ? 1 : 2,
            lineStyle: line.role === 'compare' ? LineStyle.Dashed : LineStyle.Solid,
            priceScaleId: line.scale,
            priceLineVisible: false,
            lastValueVisible: true,
            priceFormat,
            // Density-aware (v2): up to 80 points each value is a dot of radius 3.5 on the line; above, the line alone.
            pointMarkersVisible: !marks(line.points.length).dense && line.role !== 'compare',
            pointMarkersRadius: 3.5,
          },
          paneIndex,
        );
        series.setData(line.points.map((p) => ({ time: ts(p.time), value: p.value })));
        if (line.band) series.attachPrimitive(new BandFillPrimitive(line.band.lo, line.band.hi, withAlpha(line.color, 0.16)));
        if (pane.rebase) rebased.push({ line, series, base: null });
        if (!first) {
          first = series;
          for (const r of pane.refLines) {
            series.createPriceLine({
              price: r.value,
              color: C.axis,
              lineWidth: 1,
              lineStyle: LineStyle.Dashed,
              axisLabelVisible: false,
              title: r.label,
            });
          }
        }
      }

      if (first && pane.markers.length && times.length) {
        const markers: SeriesMarker<Time>[] = pane.markers.map((m) => ({
          time: ts(times[nearestIndex(times, m.time)]),
          position: m.kind === 'break' ? 'aboveBar' : 'belowBar',
          shape: m.kind === 'break' ? 'arrowDown' : 'circle',
          color: m.kind === 'break' ? C.brk : C.event,
          text: m.label,
          size: 0.8,
        }));
        createSeriesMarkers(first, markers);
      }

      const prim = new TimeBandsPrimitive(times);
      const paneApi = chart.panes()[paneIndex];
      paneApi?.attachPrimitive(prim);
      prim.setStatic(
        pane.shading.map((s) => ({
          from: s.from,
          to: s.to,
          fill: C.regime[s.state] ?? 'transparent',
          label: s.state === 'normal' ? undefined : `${s.state}${s.probability != null ? ` ${fmtNum(s.probability, 2)}` : ''}`,
          labelColor: C.regimeLabel[s.state],
        })),
        breaks.map((b) => ({ t: b.time, color: C.brk, dash: [2, 3] })),
      );
      prim.setSelection(selectionRef.current);
      prims.push(prim);
      const saved = stretchRef.current?.[pane.id];
      if (saved) paneApi?.setStretchFactor(saved);
      else if (panes.length >= 3) paneApi?.setStretchFactor(paneIndex === 0 ? 1.6 : 1);
    });
    primitivesRef.current = prims;
    chart.timeScale().fitContent();

    // Rebase to 100 at the first value in view, again whenever the visible range moves (one frame at most).
    let rebaseFrame = 0;
    const rebase = () => {
      rebaseFrame = 0;
      if (!rebased.length || !times.length) return;
      const range = chart.timeScale().getVisibleLogicalRange();
      const start = times[Math.min(times.length - 1, Math.max(0, Math.ceil(range?.from ?? 0)))];
      const next: Record<string, number> = {};
      for (const r of rebased) {
        const first = r.line.points.find((p) => p.time >= start) ?? r.line.points[r.line.points.length - 1];
        const base = first && first.value !== 0 ? first.value : null;
        if (base == null) continue;
        next[r.line.key] = base;
        if (base !== r.base) {
          r.base = base;
          r.series.setData(r.line.points.map((p) => ({ time: ts(p.time), value: (p.value / base) * 100 })));
        }
      }
      setBases((prev) => (Object.keys(next).every((k) => prev[k] === next[k]) && Object.keys(prev).length === Object.keys(next).length ? prev : next));
    };
    const onRange = () => {
      if (!rebaseFrame) rebaseFrame = requestAnimationFrame(rebase);
    };
    if (rebased.length) {
      rebase();
      chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    }

    // Pane legends, positioned from each pane's element.
    const placeLegends = () => {
      const root = el.getBoundingClientRect();
      const next = chart.panes().map((p, i) => {
        const r = p.getHTMLElement()?.getBoundingClientRect();
        return { id: panes[i]?.id ?? String(i), top: r ? r.top - root.top : 0 };
      });
      setLegends((prev) =>
        prev.length === next.length && prev.every((l, i) => l.id === next[i].id && Math.abs(l.top - next[i].top) < 0.5) ? prev : next,
      );
    };
    const ro = new ResizeObserver(() => requestAnimationFrame(placeLegends));
    ro.observe(el);
    requestAnimationFrame(placeLegends);

    chart.subscribeCrosshairMove((param) => {
      const t = param.time != null ? (param.time as number) : null;
      setHoverT(t);
      onHoverRef.current?.(t);
      placeLegends(); // panes may have been resized by dragging a separator
    });

    // Drag to select a range on the shared time axis.
    /** Bar index under clientX. With clamp, a pointer past either edge snaps to the first or last bar. */
    const indexAt = (clientX: number, clamp = false): number | null => {
      const rect = el.getBoundingClientRect();
      let left = 0;
      chart.panes().forEach((_, i) => {
        try {
          left = Math.max(left, chart.priceScale('left', i).width());
        } catch {
          /* pane without a left scale */
        }
      });
      const w = chart.timeScale().width();
      let x = clientX - rect.left - left;
      if (clamp) x = Math.max(0, Math.min(w, x));
      else if (x < 0 || x > w) return null;
      const logical = chart.timeScale().coordinateToLogical(x);
      if (logical == null || times.length === 0) return null;
      return Math.max(0, Math.min(times.length - 1, Math.round(logical)));
    };
    let start: { i: number; x: number } | null = null;
    let moved = false;
    let downInChart = false;
    const readStretch = () => {
      const out: Record<string, number> = {};
      chart.panes().forEach((p, i) => {
        if (panes[i]) out[panes[i].id] = Number(p.getStretchFactor().toFixed(4));
      });
      return out;
    };
    let lastStretch = JSON.stringify(readStretch());
    const live = (a: number, b: number): SelectedRange => ({ from: times[Math.min(a, b)], to: times[Math.max(a, b)] });
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      downInChart = true;
      const i = indexAt(e.clientX);
      if (i == null) return;
      start = { i, x: e.clientX };
      moved = false;
    };
    const onMove = (e: PointerEvent) => {
      if (!start) return;
      if (!moved && Math.abs(e.clientX - start.x) < 4) return;
      moved = true;
      setDragging(true);
      const i = indexAt(e.clientX, true) ?? start.i;
      const sel = live(start.i, i);
      for (const p of prims) p.setSelection(sel);
    };
    const onUp = (e: PointerEvent) => {
      if (downInChart) {
        downInChart = false;
        // A separator drag changes the panes' stretch factors; report them so the layout can be saved.
        requestAnimationFrame(() => {
          const now = readStretch();
          const json = JSON.stringify(now);
          if (json !== lastStretch) {
            lastStretch = json;
            onStretchRef.current?.(now);
          }
        });
      }
      if (!start) return;
      if (moved) {
        const i = indexAt(e.clientX, true) ?? start.i;
        const sel = live(start.i, i);
        if (sel.to > sel.from) onSelectRef.current?.(sel);
        else for (const p of prims) p.setSelection(selectionRef.current);
      }
      start = null;
      moved = false;
      setDragging(false);
    };
    const onDbl = () => onSelectRef.current?.(null);
    el.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    el.addEventListener('dblclick', onDbl);

    return () => {
      ro.disconnect();
      el.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      el.removeEventListener('dblclick', onDbl);
      primitivesRef.current = [];
      chartRef.current = null;
      if (rebaseFrame) cancelAnimationFrame(rebaseFrame);
      if (rebased.length) chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      chart.remove();
    };
  }, [panes, times, mode]);

  // Release markers: placed at their bars, then positioned by the chart's own time scale on every scroll, zoom and resize.
  const [evXs, setEvXs] = useState<{ e: MacroEvent; x: number }[]>([]);
  useEffect(() => {
    const chart = chartRef.current;
    const el = containerRef.current;
    if (!chart || !el || !events || events.on.size === 0 || !times.length) {
      setEvXs([]);
      return;
    }
    const placed = placeEvents(events.all, events.on, times.map((t) => t * 1000));
    let frame = 0;
    const place = () => {
      frame = 0;
      const width = el.clientWidth;
      const next: { e: MacroEvent; x: number }[] = [];
      for (const { e, t } of placed) {
        const x = chart.timeScale().timeToCoordinate(ts((t / 1000) as Sec));
        if (x != null && x >= 0 && x <= width - 64) next.push({ e, x });
      }
      setEvXs(next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    place();
    chart.timeScale().subscribeVisibleLogicalRangeChange(schedule);
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      ro.disconnect();
      try {
        chart.timeScale().unsubscribeVisibleLogicalRangeChange(schedule);
      } catch {
        // the chart was already removed with its subscriptions
      }
    };
  }, [events, times, panes, mode]);

  // Selection changes from outside (or after a committed drag) only repaint the bands.
  useEffect(() => {
    for (const p of primitivesRef.current) p.setSelection(selection);
  }, [selection]);

  if (panes.length === 0) {
    return (
      <div className="chart-empty" style={height ? { height } : undefined}>
        No panes to draw yet.
      </div>
    );
  }

  const lastT = times[times.length - 1];
  const t = hoverT ?? lastT;
  return (
    <div className={`stacked-chart${dragging ? ' is-dragging' : ''}`} style={height ? { height } : undefined}>
      <div ref={containerRef} className="stacked-chart-canvas" />
      {evXs.length > 0 && <EventOverlay items={evXs} />}
      {legends.map((lg, i) => {
        const pane = panes[i];
        if (!pane) return null;
        return (
          <div key={lg.id} className="pane-legend" style={{ top: lg.top + 4 }}>
            <span className="pane-title">{pane.title}</span>
            <StaleChip lines={pane.lines} />
            {pane.lines.map((l) => {
              const v = valueAtOrBefore(l.points, t);
              const lo = l.band ? valueAtOrBefore(l.band.lo, t) : null;
              const hi = l.band ? valueAtOrBefore(l.band.hi, t) : null;
              return (
                <span key={l.key} className="mono legend-val" title={provenanceTitle(l.provenance, l.cadence)}>
                  <span className="legend-swatch" style={{ background: l.color }} aria-hidden="true" />
                  {l.name}{' '}
                  {pane.rebase && v && bases[l.key] ? (
                    <>
                      <b style={{ color: l.color }}>{fmtNum((v.value / bases[l.key]) * 100, 1)}</b> <span className="muted">({fmtNum(v.value)})</span>
                    </>
                  ) : (
                    <b style={{ color: l.color }}>{v ? fmtNum(v.value) : '—'}</b>
                  )}
                  {lo && hi && (
                    <span className="muted">
                      {' '}
                      [{fmtNum(lo.value)}, {fmtNum(hi.value)}]
                    </span>
                  )}
                  {l.companion && (
                    <span className="muted">
                      {' '}
                      · {l.companion.name} {(() => {
                        const c = valueAtOrBefore(l.companion.points, t);
                        return c ? fmtNum(c.value) : '—';
                      })()}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/** TR-02: a pane whose data is older than its source's rhythm allows says so next to its title. */
function StaleChip({ lines }: { lines: readonly ChartLine[] }) {
  const snapshot = useSnapshotMode();
  const worst = lines.map((l) => worstFreshness(l.provenance, l.cadence)).find((f) => f?.status === 'stale');
  if (snapshot || !worst) return null;
  return (
    <span className="stale-tag" title={worst.reason}>
      stale · {worst.age}
    </span>
  );
}
