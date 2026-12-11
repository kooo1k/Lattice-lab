import { describe, expect, it, vi } from 'vitest';
import type { PanePayload, Provenance } from '@contracts';
import { cleaningLog, createHoverStore, dataWindowRows } from './bottomTabs';
import { buildChartModel } from './chartModel';
import { isoToSec } from './time';

const day = (d: number) => `2026-01-${String(d).padStart(2, '0')}T00:00:00Z`;

describe('data window (BL-08)', () => {
  const daily: PanePayload = {
    kind: 'pane',
    title: 'Beta',
    lines: [
      {
        name: 'beta',
        points: [1, 2, 3].map((d) => [day(d), d] as [string, number]),
        band: { lo: [1, 2, 3].map((d) => [day(d), d - 0.5] as [string, number]), hi: [1, 2, 3].map((d) => [day(d), d + 0.5] as [string, number]) },
      },
    ],
  };
  const weekly: PanePayload = { kind: 'pane', title: 'Reserves', lines: [{ name: 'reserves', points: [[day(1), 3.2]] }] };
  const model = buildChartModel([
    { id: 'b', studyId: 'rolling_beta', payload: daily },
    { id: 'r', studyId: 'level', payload: weekly },
  ]);

  it('reads every pane at one time, with the interval', () => {
    const rows = dataWindowRows(model, isoToSec(day(2)));
    expect(rows.map((r) => [r.line, r.value, r.lo, r.hi, r.carried])).toEqual([
      ['beta', 2, 1.5, 2.5, false],
      ['reserves', 3.2, null, null, true],
    ]);
    expect(rows[1].at).toBe(isoToSec(day(1)));
  });

  it('shows nothing before a series starts', () => {
    expect(dataWindowRows(model, isoToSec('2025-12-31T00:00:00Z')).map((r) => r.value)).toEqual([null, null]);
  });
});

describe('cleaning log (BL-08)', () => {
  const prov = (over: Partial<Provenance>): Provenance => ({
    source: 'fred',
    endpoint: 'DFII10',
    fetchedAt: '2026-12-11T14:31:00Z',
    asOf: '2026-12-11T14:31:00Z',
    cleaning: [],
    ...over,
  });
  it('lists each step once and names everything that uses it', () => {
    const gap = { kind: 'gap_fill' as const, count: 2, detail: 'holiday gaps carried forward, flagged' };
    const { rows, feeds } = cleaningLog([
      { usedBy: 'Rolling beta', provenance: [prov({ cleaning: [gap] }), prov({ source: 'coingecko', endpoint: '/coins/bitcoin', sample: true })] },
      { usedBy: 'Granger', provenance: [prov({ cleaning: [gap] })] },
      { usedBy: 'Rolling beta', provenance: [prov({ cleaning: [gap] })] },
    ]);
    expect(feeds).toBe(2);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'gap_fill', count: 2, usedBy: 'Rolling beta, Granger', source: 'fred' });
  });
  it('is empty when no feed reports cleaning (the current fixtures)', () => {
    expect(cleaningLog([{ usedBy: 'x', provenance: [prov({})] }]).rows).toEqual([]);
  });
});

describe('hover store', () => {
  it('notifies only on change', () => {
    const s = createHoverStore();
    const f = vi.fn();
    const off = s.subscribe(f);
    s.set(5);
    s.set(5);
    s.set(null);
    expect(f).toHaveBeenCalledTimes(2);
    off();
    s.set(7);
    expect(f).toHaveBeenCalledTimes(2);
    expect(s.get()).toBe(7);
  });
});
