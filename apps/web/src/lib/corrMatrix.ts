// Reading the API's correlation matrix (the corr_heatmap study) for the heatmap: the series, each pair's correlation,
// whether it survives the Benjamini–Hochberg correction across the matrix, and the pair's interval, p and q from the
// study's stats. Formatting and lookup only; every number is the API's.
import type { StudyDef, StudyResult } from '@contracts';

export interface CorrCell {
  i: number;
  j: number;
  rho: number | null;
  significant: boolean;
  ci: [number, number] | null;
  p: number | null;
  q: number | null;
}
export interface CorrMatrix {
  ids: string[];
  cells: CorrCell[][];
  window: number | null;
}

export function readCorrMatrix(r: StudyResult | null): CorrMatrix | null {
  if (!r || r.payload.kind !== 'lens') return null;
  const d = (r.payload as { data?: { labels?: unknown; matrix?: unknown; significant?: unknown } }).data;
  if (!d || !Array.isArray(d.labels) || !Array.isArray(d.matrix)) return null;
  const ids = d.labels.map(String);
  const sig = Array.isArray(d.significant) ? (d.significant as boolean[][]) : [];
  const stat = (a: string, b: string) => r.stats.find((s) => s.name === `${a}/${b} rho` || s.name === `${b}/${a} rho`) ?? null;
  const cells = ids.map((a, i) =>
    ids.map((b, j) => {
      const v = (d.matrix as unknown[][])[i]?.[j];
      const s = i === j ? null : stat(a, b);
      return {
        i,
        j,
        rho: typeof v === 'number' && Number.isFinite(v) ? v : null,
        significant: !!sig[i]?.[j],
        ci: s?.ci ? [s.ci[0], s.ci[1]] : null,
        p: s?.p ?? null,
        q: s?.q ?? null,
      } satisfies CorrCell;
    }),
  );
  const w = Number(r.params?.window);
  return { ids, cells, window: Number.isFinite(w) ? w : null };
}

/** The correlation windows the API offers: the correlation surface's own windows, in days. */
export function corrWindows(defs: readonly StudyDef[]): number[] {
  const def = defs.find((d) => d.id === 'corr_surface')?.inputs.find((i) => i.name === 'window')?.default;
  return String(def ?? '')
    .split(',')
    .map((s) => Number(s.trim().replace(/D$/i, '')))
    .filter((n) => Number.isFinite(n) && n > 0);
}
