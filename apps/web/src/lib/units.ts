// Units of the series behind a study result (params.seriesMetadata: a JSON string of { key: { label, unit } }).
// Since the units change on the API (eca4caa), values arrive in their display unit: "%" (percent change or log
// return) or "bp" (basis points). Nothing here converts a value; it only says which unit it is in.
import type { StudyResult } from '@contracts';

export type Unit = 'pct' | 'bp' | 'raw';

export interface SeriesMeta {
  label: string;
  unit: string;
}

export function seriesMetadata(r: Pick<StudyResult, 'params'> | null | undefined): Record<string, SeriesMeta> {
  const raw = r?.params?.seriesMetadata;
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, SeriesMeta> = {};
    for (const [k, m] of Object.entries(v as Record<string, unknown>)) {
      if (m && typeof m === 'object' && typeof (m as SeriesMeta).unit === 'string') {
        out[k] = { label: typeof (m as SeriesMeta).label === 'string' ? (m as SeriesMeta).label : k, unit: (m as SeriesMeta).unit };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function toUnit(u: string | undefined): Unit {
  if (u === '%') return 'pct';
  if (u === 'bp') return 'bp';
  return 'raw';
}

/** The outcome's unit and each term's, for a model_fit result: keyed by params.y and the term ids. */
export function modelUnits(r: StudyResult | null | undefined): { y: Unit; x: (termId: string) => Unit } {
  const meta = seriesMetadata(r);
  const yKey = typeof r?.params?.y === 'string' ? r.params.y : '';
  return { y: toUnit(meta[yKey]?.unit), x: (id) => toUnit(meta[id]?.unit) };
}

export const UNIT_SUFFIX: Record<Unit, string> = { pct: '%', bp: 'bp', raw: '' };
