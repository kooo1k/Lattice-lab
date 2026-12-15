import type { Provenance, SourceHealth, SourceId } from '@contracts';
import { reasonLabel } from './reasons';

export const SOURCE_LABEL: Record<SourceId, string> = {
  coingecko: 'CoinGecko API',
  fred: 'FRED',
  nyfed: 'New York Fed',
  treasury: 'US Treasury',
  fed_h41: 'Fed H.4.1',
  solana: 'Solana',
  derived: 'Lattice (derived)',
};

export function anySample(provs: readonly Provenance[]): boolean {
  return provs.some((p) => p.sample === true);
}

export function hasCoinGecko(provs: readonly Provenance[]): boolean {
  return provs.some((p) => p.source === 'coingecko');
}

/** Distinct sources in first-seen order. */
export function sourcesOf(provs: readonly Provenance[]): SourceId[] {
  return [...new Set(provs.map((p) => p.source))];
}

/** Latest `asOf` across provenance, or null. */
export function latestAsOf(provs: readonly Provenance[]): string | null {
  let best: string | null = null;
  for (const p of provs) if (p.asOf && (!best || Date.parse(p.asOf) > Date.parse(best))) best = p.asOf;
  return best;
}

export interface SourcesSummary {
  live: number;
  total: number;
  tone: 'live' | 'degraded' | 'down';
  label: string;
}

/** Header summary from GET /sources. Sources marked not_connected are not counted against health. */
export function summarizeSources(list: readonly SourceHealth[]): SourcesSummary {
  const connected = list.filter((s) => s.status !== 'not_connected');
  const live = connected.filter((s) => s.status === 'live').length;
  const anyDown = connected.some((s) => s.status === 'down');
  const anyDegraded = connected.some((s) => s.status === 'degraded');
  const tone = anyDown ? 'down' : anyDegraded ? 'degraded' : 'live';
  const label =
    connected.length === 0
      ? 'No sources connected'
      : live === connected.length
        ? `${live} source${live === 1 ? '' : 's'} live`
        : `${live} of ${connected.length} sources live`;
  return { live, total: connected.length, tone, label };
}

/**
 * What a feed is, in words: the UI never shows an API path (the exact request is in the Inspector's Prove layer).
 * "price history", "1h pool candles", "Solana pool screen".
 */
export function feedLabel(p: Pick<Provenance, 'source' | 'endpoint'>): string {
  const e = p.endpoint.toLowerCase();
  if (p.source === 'derived') return 'computed by Lattice';
  if (e.includes('megafilter') || e.includes('/pools/screen')) return 'Solana pool screen';
  if (e.includes('ohlcv/hour') || e.includes('ohlcv/1h')) return '1h pool candles';
  if (e.includes('ohlcv')) return 'pool candles';
  if (e.includes('/rwas/')) return 'tokenized asset prices';
  if (e.includes('market_chart')) return 'price history';
  if (e.includes('/pools')) return 'pool data';
  if (e.includes('observations')) return 'economic series';
  if (e.includes('wallet') || e.includes('portfolio')) return 'wallet holdings';
  if (e.includes('/tokens/') && e.includes('/info')) return 'Solana token info';
  if (e.includes('/tokens/')) return 'Solana token data';
  return 'data feed';
}

/** An error in words: the reason without the request path, status and error code (those stay in the hover). */
export function plainError(message: string): string {
  if (/\(not_configured\)|API address is not set/i.test(message)) return 'This deployment has no Lattice API address set.';
  if (/cannot reach the api/i.test(message) || /\(network\)/.test(message)) return 'The Lattice API is not answering.';
  const m = message.match(/^\/\S*\s+returned\s+\d+\s+\([^)]*\):\s*(.*)$/s);
  const reason = reasonLabel((m ? m[1] : message).trim());
  return reason ? reason.charAt(0).toUpperCase() + reason.slice(1) : 'Something went wrong.';
}
