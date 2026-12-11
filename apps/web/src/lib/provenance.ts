import type { Provenance, SourceHealth, SourceId } from '@contracts';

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
