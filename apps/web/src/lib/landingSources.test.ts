import { describe, expect, it } from 'vitest';
import { endpointGroup, groupCoinGecko } from './landingSources';
import type { EndpointRow } from './sources';

const row = (source: string, endpoint: string, calls: number): EndpointRow => ({ source, endpoint, calls, failures: 0, lastFailure: null, lastAt: null, feeds: [], replayed: false });

describe('landing data used', () => {
  it('groups endpoints by path', () => {
    expect(endpointGroup('/coins/{id}/market_chart/range')).toBe('prices');
    expect(endpointGroup('/rwas/{id}/market_chart')).toBe('tokenized');
    expect(endpointGroup('/onchain/networks/solana/pools/{address}/trades')).toBe('onchain');
    expect(endpointGroup('/derivatives?include_tickers=unexpired')).toBe('derivatives');
  });

  it('keeps CoinGecko only, merges query variants and orders by calls', () => {
    const g = groupCoinGecko([
      row('fred', '/fred/series/observations', 9),
      row('coingecko', '/derivatives', 1),
      row('coingecko', '/derivatives?include_tickers=unexpired', 2),
      row('coingecko', '/coins/markets', 1),
      row('coingecko', '/coins/{id}/market_chart/range', 20),
    ]);
    expect(g.derivatives).toEqual([{ endpoint: '/derivatives', calls: 3 }]);
    expect(g.prices.map((e) => e.endpoint)).toEqual(['/coins/{id}/market_chart/range', '/coins/markets']);
    expect(g.tokenized).toEqual([]);
    expect(g.onchain).toEqual([]);
  });
});
