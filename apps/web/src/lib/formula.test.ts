import type { StudyResult } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { formulaError, formulaSummary } from './formula';

const err = (code: string, message: string) => new ApiError(400, code, message, '/studies/run');
const result = (payload: unknown, params: Record<string, string> = {}) => ({ payload, params }) as unknown as StudyResult;

describe('custom series wording', () => {
  it('names an unknown series and says how to write one', () => {
    expect(formulaError(err('unknown_instrument', 'Unknown instrument id: foo'))).toMatch(/^“foo” is not a series name\. .*_ret.*_change/);
  });
  it('explains returns on a non-price series', () => {
    expect(formulaError(err('invalid_params', 'us10y_real_ret requires a market price series.'))).toBe(
      'us10y_real_ret: returns (_ret) need a price series. For a rate or a level, use _change instead.',
    );
  });
  it('passes the grammar messages through', () => {
    expect(formulaError(err('invalid_params', "Expected ',' in the formula."))).toBe("Expected ',' in the formula.");
  });
  it('summarises a computed series', () => {
    const s = formulaSummary(result({ kind: 'pane', title: 'Spread', lines: [{ points: [['2026-01-01T00:00:00Z', 1], ['2026-01-02T00:00:00Z', 2]] }] }, { unit: '%' }));
    expect(s).toMatchObject({ title: 'Spread', unit: '%', count: 2, from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z', empty: null });
  });
  it('reads the reason when nothing was computed', () => {
    const s = formulaSummary(result({ kind: 'lens', title: 'Insufficient observations', data: { columns: ['Reason'], rows: [['No dates have enough observed inputs for the formula.']] } }));
    expect(s.empty).toBe('No dates have enough observed inputs for the formula.');
    expect(s.count).toBe(0);
  });
});
