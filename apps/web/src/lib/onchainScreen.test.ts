import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS, cellTitle, filterError, fmtCell, fmtHours, fmtUsd, screenQuery, screenTable, sortRows } from './onchainScreen';

describe('on-chain pool screen (BL-16)', () => {
  it('builds the query, leaving empty fields to the API', () => {
    expect(screenQuery(DEFAULT_FILTERS)).toBe('minLiquidityUsd=10000&excludeHoneypots=true');
    expect(screenQuery({ ...DEFAULT_FILTERS, minLiquidityUsd: '', minAgeHours: ' 24 ', maxTop10Pct: '40', excludeHoneypots: false, quoteTokenPreset: 'rwa_stock' })).toBe(
      'minAgeHours=24&maxTop10Pct=40&excludeHoneypots=false&quoteTokenPreset=rwa_stock',
    );
  });

  it('checks filters before asking', () => {
    expect(filterError(DEFAULT_FILTERS)).toBeNull();
    expect(filterError({ ...DEFAULT_FILTERS, minAgeHours: 'abc' })).toMatch(/^Minimum age must be a number/);
    expect(filterError({ ...DEFAULT_FILTERS, minLiquidityUsd: '-1' })).toMatch(/^Minimum liquidity/);
    expect(filterError({ ...DEFAULT_FILTERS, maxTop10Pct: '140' })).toMatch(/percentage/);
  });

  it('reads the table lens and types its columns', () => {
    const t = screenTable({
      columns: ['Pool', 'DEX', 'Liquidity (USD)', 'Age (h)', 'Top 10 (%)', 'GT Score', 'Quote RWA'],
      rows: [['SOL / USDC', 'Orca', 14286877.55, 5390.5, 59.56, 89.61, null], 'junk', ['A / B', 'X', Number.NaN, 6.08, null, null, null]],
    });
    expect(t?.columns.map((c) => c.kind)).toEqual(['text', 'text', 'usd', 'hours', 'pct', 'score', 'text']);
    expect(t?.rows).toHaveLength(2);
    expect(t?.rows[1][2]).toBeNull();
    expect(screenTable({ columns: 'x' })).toBeNull();
    expect(screenTable(null)).toBeNull();
  });

  it('sorts with missing values last in both directions', () => {
    const rows = [['a', 2], ['b', null], ['c', 9]];
    expect(sortRows(rows, 1, 'desc').map((r) => r[0])).toEqual(['c', 'a', 'b']);
    expect(sortRows(rows, 1, 'asc').map((r) => r[0])).toEqual(['a', 'c', 'b']);
    expect(sortRows(rows, 0, 'desc').map((r) => r[0])).toEqual(['c', 'b', 'a']);
  });

  it('formats compactly and keeps the full value for the hover', () => {
    expect([fmtUsd(940), fmtUsd(412_300), fmtUsd(3_035_426), fmtUsd(551_759_826_297)]).toEqual(['$940', '$412k', '$3.04M', '$551.76B']);
    expect([fmtHours(6.08), fmtHours(44.6), fmtHours(1515), fmtHours(18326)]).toEqual(['6.1 h', '45 h', '63 d', '2.1 y']);
    expect([fmtCell(59.56, 'pct'), fmtCell(null, 'usd'), fmtCell('Orca', 'text')]).toEqual(['60%', '—', 'Orca']);
    expect(cellTitle(14286877.55, 'Liquidity (USD)')).toBe('Liquidity (USD): 14,286,877.55');
    expect(cellTitle(null, 'Top 10 (%)')).toBe('Top 10 (%): not reported');
  });
});
