// The API's endpoint catalogue (/sources/catalogue), read for the landing page and Sources: every upstream endpoint
// the API can use, by provider and purpose, with the count the API recorded. Counts and words for them only.
import type { SourceCatalogue } from './api';

/** What a count means, by the API's count basis. */
export function countBasisWords(c: Pick<SourceCatalogue, 'countBasis'>): { note: string } {
  switch (c.countBasis) {
    case 'archive_responses':
      return { note: 'Counts are the responses recorded in the data snapshot.' };
    case 'capture_calls':
      return { note: 'Counts are the calls made while the data snapshot was captured.' };
    case 'recent_calls':
      return { note: 'Counts are the calls made since the API started.' };
    default:
      return { note: '' };
  }
}

/** A count in the catalogue's own terms: snapshot responses are "recorded", calls are calls. */
export function countWords(n: number, basis?: SourceCatalogue['countBasis']): string {
  if (basis === 'archive_responses') return n === 0 ? 'none recorded' : `${n} recorded`;
  if (n === 0) return 'not called';
  return n === 1 ? '1 call' : `${n} calls`;
}

/** The catalogue split into CoinGecko's groups (shown in full) and the other providers (summarised). */
export function splitCatalogue(c: SourceCatalogue) {
  const coingecko = c.groups.filter((g) => g.source === 'coingecko');
  const others = c.groups.filter((g) => g.source !== 'coingecko');
  return { coingecko, others };
}
