import { describe, expect, it } from 'vitest';
import type { SourceCatalogue } from './api';
import { countBasisWords, countWords, splitCatalogue } from './landingSources';

const catalogue: SourceCatalogue = {
  countBasis: 'archive_responses',
  snapshotAt: '2026-12-11T14:31:00+00:00',
  groups: [
    { source: 'coingecko', group: 'Prices and history', endpoints: [{ endpoint: '/coins/markets', purpose: 'Current prices', count: 0 }] },
    { source: 'coingecko', group: 'Derivatives', endpoints: [{ endpoint: '/derivatives', purpose: 'Funding', count: 1 }] },
    { source: 'fred', group: 'US macro releases', endpoints: [{ endpoint: '/fred/release/dates', purpose: 'Calendar', count: 2 }] },
  ],
};

describe('endpoint catalogue', () => {
  it('keeps CoinGecko groups in the API order and sets the other providers apart', () => {
    const s = splitCatalogue(catalogue);
    expect(s.coingecko.map((g) => g.group)).toEqual(['Prices and history', 'Derivatives']);
    expect(s.others.map((g) => g.source)).toEqual(['fred']);
  });
  it('words the count basis', () => {
    expect(countBasisWords(catalogue).note).toMatch(/snapshot/);
    expect(countBasisWords({ countBasis: 'recent_calls' }).note).toMatch(/since the API started/);
    expect(countBasisWords({ countBasis: 'other' }).note).toBe('');
    expect(countWords(1)).toBe('1 call');
    expect(countWords(0, 'recent_calls')).toBe('not called');
    expect(countWords(14, 'archive_responses')).toBe('14 recorded');
    expect(countWords(0, 'archive_responses')).toBe('none recorded');
  });
});
