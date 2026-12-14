// Custom series (BL-13): the API's formula_series study checks and computes a formula; this module only words its
// answer. Nothing here parses or evaluates a formula.
import type { StudyResult } from '@contracts';
import { ApiError, describeError } from './api';
import { plainError } from './provenance';

/** The API's refusal of a formula, in plain words. */
export function formulaError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'unknown_instrument') {
      const name = e.message.match(/Unknown instrument id:\s*(.+)$/)?.[1]?.trim();
      return `${name ? `“${name}” is not a series name.` : 'A name in the formula is not a series.'} Use a name from the series search, with _ret for daily returns or _change for daily changes.`;
    }
    const needsPrice = e.message.match(/^(\S+) requires a market price series/);
    if (needsPrice) return `${needsPrice[1]}: returns (_ret) need a price series. For a rate or a level, use _change instead.`;
    if (e.code === 'invalid_params') return e.message;
  }
  return plainError(describeError(e));
}

export interface FormulaSummary {
  title: string;
  unit: string | null;
  count: number;
  from: string | null;
  to: string | null;
  /** Set when the API computed nothing (for example too few observations). */
  empty: string | null;
}

/** What the API returned for a formula: its title, unit, number of values and their dates. */
export function formulaSummary(r: StudyResult): FormulaSummary {
  const p = r.payload as { kind?: string; title?: string; lines?: { points: [string, number][] }[]; data?: { rows?: unknown[][] } };
  const points = p.lines?.[0]?.points ?? [];
  const unit = typeof r.params.unit === 'string' ? r.params.unit : null;
  return {
    title: p.title ?? 'Derived series',
    unit,
    count: points.length,
    from: points[0]?.[0] ?? null,
    to: points[points.length - 1]?.[0] ?? null,
    // With no values the API answers with a one-row table holding the reason.
    empty: points.length ? null : String(p.data?.rows?.[0]?.[0] ?? p.title ?? 'The formula produced no values for this range.'),
  };
}
