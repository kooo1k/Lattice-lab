'use client';

// Draws a lens payload with Plotly (loaded on demand: it is large and browser-only), or as a table.
import type { LensPayload } from '@contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtNum } from '@/lib/format';
import { lensFigure, lensTable } from '@/lib/lensFigures';
import { useThemeMode } from '@/lib/themeMode';

type PlotlyModule = typeof import('plotly.js-dist-min');
let plotlyPromise: Promise<PlotlyModule> | null = null;
const loadPlotly = () =>
  (plotlyPromise ??= import('plotly.js-dist-min').then((m) => ((m as unknown as { default?: PlotlyModule }).default ?? m) as PlotlyModule));

export function DataTable({ columns, rows }: { columns: string[]; rows: (string | number | null)[][] }) {
  return (
    <div className="table-wrap">
      <table className="mono">
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th key={i} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c == null ? '—' : typeof c === 'number' ? fmtNum(c) : c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LensPlot({ payload, height = 300 }: { payload: LensPayload; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  // The figure is rebuilt with the theme's colours whenever the theme changes.
  const mode = useThemeMode();
  const fig = useMemo(() => lensFigure(payload), [payload, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const [loadError, setLoadError] = useState<string | null>(null);
  const [asTable, setAsTable] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || fig.kind !== 'plot' || asTable) return;
    let alive = true;
    let ro: ResizeObserver | null = null;
    loadPlotly()
      .then((Plotly) => {
        if (!alive) return;
        Plotly.react(el, fig.data, { ...fig.layout, autosize: true }, {
          displaylogo: false,
          responsive: true,
          modeBarButtonsToRemove: ['select2d', 'lasso2d', 'toImage', 'sendDataToCloud'] as never,
        });
        ro = new ResizeObserver(() => {
          // Plotly throws on a hidden or detached div (tab switch, unmount); there is nothing to resize then.
          if (!el.isConnected || el.offsetParent === null) return;
          try {
            void Plotly.Plots.resize(el);
          } catch {
            /* not displayed */
          }
        });
        ro.observe(el);
      })
      .catch((e) => alive && setLoadError(`Could not load the chart library: ${(e as Error).message}`));
    return () => {
      alive = false;
      ro?.disconnect();
      loadPlotly()
        .then((Plotly) => Plotly.purge(el))
        .catch(() => {});
    };
  }, [fig, asTable]);

  if (fig.kind === 'error') return <div className="lens-error">This lens could not be drawn: {fig.message}</div>;
  if (fig.kind === 'table') return <DataTable columns={fig.columns} rows={fig.rows} />;
  const t = asTable ? lensTable(payload) : null;
  return (
    <div className="lens-plot">
      <div className="lens-plot-tools">
        <button type="button" className="btn-ghost small" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
          {asTable ? 'Chart' : 'Table'}
        </button>
      </div>
      {loadError && <div className="lens-error">{loadError}</div>}
      {t ? (
        <>
          <DataTable columns={t.columns} rows={t.rows} />
          {t.truncated && <div className="muted small">First 500 rows shown.</div>}
        </>
      ) : (
        <div ref={ref} className="plotly-host" style={{ height }} role="img" aria-label={`${payload.title}: ${payload.lens} chart. Use the Table button for the numbers.`} />
      )}
    </div>
  );
}
