// Landing page "Data used": the CoinGecko endpoints in the API's call log, grouped by what they supply.
// Grouping is by the endpoint's path only; counts are the log's own.
import type { EndpointRow } from './sources';

export type EndpointGroupKey = 'prices' | 'tokenized' | 'onchain' | 'derivatives';

export const ENDPOINT_GROUPS: readonly { key: EndpointGroupKey; title: string }[] = [
  { key: 'prices', title: 'Prices and history' },
  { key: 'tokenized', title: 'Tokenized assets' },
  { key: 'onchain', title: 'On-chain pools and trades' },
  { key: 'derivatives', title: 'Derivatives' },
];

export function endpointGroup(endpoint: string): EndpointGroupKey {
  const p = endpoint.split('?')[0];
  if (p.startsWith('/rwas')) return 'tokenized';
  if (p.startsWith('/onchain')) return 'onchain';
  if (p.startsWith('/derivatives')) return 'derivatives';
  return 'prices';
}

export interface GroupedEndpoint {
  endpoint: string;
  calls: number;
}

/** CoinGecko rows only, by group, most-called first; every group is present, empty when nothing in it was called. */
export function groupCoinGecko(rows: readonly EndpointRow[]): Record<EndpointGroupKey, GroupedEndpoint[]> {
  const out: Record<EndpointGroupKey, GroupedEndpoint[]> = { prices: [], tokenized: [], onchain: [], derivatives: [] };
  for (const r of rows) {
    if (r.source !== 'coingecko') continue;
    out[endpointGroup(r.endpoint)].push({ endpoint: r.endpoint.split('?')[0], calls: r.calls });
  }
  for (const k of Object.keys(out) as EndpointGroupKey[]) {
    const merged = new Map<string, number>();
    for (const e of out[k]) merged.set(e.endpoint, (merged.get(e.endpoint) ?? 0) + e.calls);
    out[k] = [...merged].map(([endpoint, calls]) => ({ endpoint, calls })).sort((a, b) => b.calls - a.calls || a.endpoint.localeCompare(b.endpoint));
  }
  return out;
}
