import { describe, expect, it } from 'vitest';
import type { Provenance } from '@contracts';
import { formatAge, freshness, observedFreq, provenanceTitle, staleItems, worstFreshness } from './freshness';

const NOW = Date.parse('2026-12-12T06:00:00Z');
const prov = (source: Provenance['source'], asOf: string, extra: Partial<Provenance> = {}): Provenance => ({
  source,
  endpoint: '/x',
  fetchedAt: '2026-12-11T14:31:00Z',
  asOf,
  cleaning: [],
  ...extra,
});

describe('freshness (TR-02)', () => {
  it('formats ages', () => {
    expect([formatAge(30_000), formatAge(45 * 60_000), formatAge(6 * 3600_000), formatAge(3 * 86400_000)]).toEqual(['1 min', '45 min', '6 h', '3 d']);
  });

  it('judges a daily 24/7 price by a two-day allowance', () => {
    expect(freshness(prov('coingecko', '2026-12-11T00:00:00Z'), {}, NOW).status).toBe('fresh');
    const old = freshness(prov('coingecko', '2026-12-09T00:00:00Z'), {}, NOW);
    expect(old.status).toBe('stale');
    expect(old.age).toBe('3 d old');
    expect(old.reason).toBe('Stale: the latest value is 3 d old; daily 24/7 data is expected within 2 d.');
  });

  it('lets a US-session price skip a weekend, a release lag a week, and an hourly feed only a few hours', () => {
    const friday = prov('coingecko', '2026-12-04T00:00:00Z');
    const monday = Date.parse('2026-12-07T20:00:00Z');
    expect(freshness(friday, { calendar: 'nyse' }, monday).status).toBe('fresh');
    expect(freshness(friday, { calendar: '24x7' }, monday).status).toBe('stale');
    expect(freshness(prov('fred', '2026-12-08T00:00:00Z'), {}, NOW).status).toBe('fresh');
    expect(freshness(prov('fred', '2026-12-01T00:00:00Z'), {}, NOW).status).toBe('stale');
    expect(freshness(prov('fred', '2026-12-01T00:00:00Z'), { freq: '1w' }, NOW).status).toBe('fresh');
    expect(freshness(prov('coingecko', '2026-12-12T02:00:00Z'), { freq: '1h' }, NOW).status).toBe('stale');
  });

  it('leaves Lattice’s own computations and unreadable times unjudged', () => {
    expect(freshness(prov('derived', '2026-01-01T00:00:00Z'), {}, NOW).status).toBe('unjudged');
    expect(freshness(prov('coingecko', 'not a time'), {}, NOW)).toMatchObject({ status: 'unjudged', age: 'age unknown' });
  });

  it('takes the stalest input and lists stale things once each', () => {
    const provs = [prov('coingecko', '2026-12-11T00:00:00Z'), prov('fred', '2026-11-20T00:00:00Z'), prov('derived', '2026-12-12T00:00:00Z')];
    expect(worstFreshness(provs, {}, NOW)?.status).toBe('stale');
    expect(worstFreshness([provs[2]], {}, NOW)).toBeNull();
    const items = staleItems(
      [
        { usedBy: 'Rolling beta', provenance: provs[0] },
        { usedBy: 'Rolling beta', provenance: provs[1] },
        { usedBy: 'Reserves', provenance: prov('fred', '2026-12-05T00:00:00Z'), cadence: { freq: '1w' } },
      ],
      NOW,
    );
    expect(items.map((i) => i.usedBy)).toEqual(['Rolling beta']);
  });

  it('judges a result that aligns a 24/7 price with a release by the release rhythm', () => {
    const aligned = [prov('coingecko', '2026-12-09T00:00:00Z'), prov('fred', '2026-12-09T00:00:00Z')];
    expect(worstFreshness(aligned, {}, NOW)?.status).toBe('fresh');
    expect(staleItems(aligned.map((provenance) => ({ usedBy: 'Rolling beta', provenance })), NOW)).toEqual([]);
    expect(worstFreshness([aligned[0]], {}, NOW)?.status).toBe('stale');
  });
});

describe('observed rhythm', () => {
  it('reads hourly, daily and weekly spacing from the latest observations, ignoring gaps with no value', () => {
    const at = (start: string, step: number, n: number, nulls = false) =>
      Array.from({ length: n }, (_, i) => [new Date(Date.parse(start) + i * step).toISOString(), nulls && i % 2 ? null : 1] as [string, number | null]);
    expect(observedFreq(at('2026-12-01T00:00:00Z', 3600_000, 12))).toBe('1h');
    expect(observedFreq(at('2026-12-01T00:00:00Z', 86400_000, 12))).toBe('1d');
    expect(observedFreq(at('2026-10-01T00:00:00Z', 7 * 86400_000, 12))).toBe('1w');
    expect(observedFreq(at('2026-12-01T00:00:00Z', 86400_000, 2))).toBeNull();
  });
});

describe('provenance on a number (TR-01)', () => {
  it('names source, endpoint, as-of, fetch, cleaning and sample, and the stale rule when it applies', () => {
    const t = provenanceTitle([prov('coingecko', '2026-12-09T00:00:00Z', { sample: true, cleaning: [{ kind: 'gap_fill', count: 2, detail: '' }] })], {}, NOW);
    expect(t).toBe(
      'Data by CoinGecko API · data feed · as of 09 Dec 2026 (3 d old) · fetched 11 Dec 14:31 UTC · Stale: the latest value is 3 d old; daily 24/7 data is expected within 2 d. · 1 cleaning step · sample data',
    );
    expect(provenanceTitle([prov('fred', '2026-12-11T13:30:00Z')], {}, NOW)).toMatch(/^FRED · data feed · as of 11 Dec 2026 13:30 UTC \(17 h old\)/);
    expect(provenanceTitle([], {}, NOW)).toBe('No provenance returned for this value.');
  });
});
