// On-chain Solana (BL-16): pool depth and exit liquidity, both from POST /studies/run. These helpers build the
// requests and read the results by name; every quantity is the API's. Nothing here simulates a trade.
import type { Instrument, Iso, Portfolio, StudyResult } from '@contracts';
import type { WeekendAsset } from './api';

/** The pool the API has recorded data for: tokenized NVIDIA against USDC on Raydium's concentrated-liquidity DEX. */
export const DEFAULT_POOL = { address: '49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6', label: 'NVDAx / USDC · Raydium (CLMM)' };

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isSolanaAddress = (s: string) => BASE58.test(s.trim());

/**
 * A pool snapshot must fall inside the range: the week to the end of today, which covers the API's latest pool
 * observation, whether fetched now or recorded.
 */
export function poolRange(nowMs = Date.now()): { from: Iso; to: Iso } {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: day(nowMs - 7 * 86_400_000), to: day(nowMs) };
}

export function depthRequest(pool: string, nowMs?: number) {
  return { studyId: 'pool_depth', params: { pool: pool.trim() }, range: poolRange(nowMs) };
}

export interface Holding {
  asset: string;
  amount: number;
  pool: string;
}

export function walletExitHoldings(holdings: Portfolio['holdings'], pools: readonly WeekendAsset[]) {
  return holdings.map((holding) => ({
    ...holding,
    pool: pools.find((pool) => pool.asset === holding.instrumentId && pool.poolAddress) ?? null,
  }));
}

export function exitRequest(holdings: readonly Holding[], maxImpactPct: number, nowMs?: number) {
  return {
    studyId: 'exit_liquidity',
    params: { holdings: holdings.map((h) => ({ asset: h.asset, amount: h.amount, pool: h.pool.trim() })), maxImpactPct } as unknown as Record<string, string | number>,
    range: poolRange(nowMs),
  };
}

export interface DepthBar {
  impactPct: number;
  capacity: number;
}

/** Sell capacity at each impact limit, from the stats named "<n>% sell capacity (…)", in impact order. */
export function depthBars(r: StudyResult | null): { bars: DepthBar[]; unit: string } {
  if (!r || r.studyId !== 'pool_depth') return { bars: [], unit: '' };
  const bars: DepthBar[] = [];
  let unit = '';
  for (const s of r.stats) {
    const m = s.name.match(/^(\d+(?:\.\d+)?)% sell capacity(?: \(([^)]+)\))?/i);
    if (!m || !Number.isFinite(s.value)) continue;
    bars.push({ impactPct: Number(m[1]), capacity: s.value });
    unit ||= m[2] ?? '';
  }
  return { bars: bars.sort((a, b) => a.impactPct - b.impactPct), unit };
}

export const EXIT_STATUS: Record<string, { label: string; tone: 'pos' | 'warn' | 'neg' | 'muted' }> = {
  within_limit: { label: 'Exits within the limit', tone: 'pos' },
  exceeds_impact: { label: 'Full exit moves the price too far', tone: 'warn' },
  range_exhausted: { label: 'Runs out of pool liquidity', tone: 'neg' },
  unpriced_or_no_pool: { label: 'Cannot be priced: pool state unavailable', tone: 'muted' },
};

export interface ExitRow {
  assetId: string;
  asset: string;
  holding: number | null;
  capacity: number | null;
  permitted: number | null;
  unfilled: number | null;
  fullUsd: number | null;
  permittedUsd: number | null;
  shortfallPct: number | null;
  status: string;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The exit table by column name, with each mint shown as the instrument's symbol where the API knows it. */
export function exitRows(r: StudyResult | null, instruments: readonly Instrument[]): ExitRow[] {
  if (!r || r.payload.kind !== 'lens') return [];
  const data = r.payload.data as { columns?: unknown; rows?: unknown };
  if (!Array.isArray(data.columns) || !Array.isArray(data.rows)) return [];
  const col = (name: string) => (data.columns as unknown[]).indexOf(name);
  const c = {
    asset: col('asset'),
    holding: col('holding_qty'),
    capacity: col('capacity_qty'),
    permitted: col('permitted_qty'),
    unfilled: col('unfilled_qty'),
    fullUsd: col('full_exit_usd'),
    permittedUsd: col('permitted_exit_usd'),
    shortfall: col('full_exit_shortfall_pct'),
    status: col('status'),
  };
  const symbolOf = (mint: string) => instruments.find((i) => i.ids.solanaMint === mint || i.id === mint)?.symbol ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`;
  return (data.rows as unknown[]).filter(Array.isArray).map((row) => {
    const v = row as unknown[];
    const assetId = String(v[c.asset] ?? '');
    return {
      assetId,
      asset: symbolOf(assetId),
      holding: num(v[c.holding]),
      capacity: num(v[c.capacity]),
      permitted: num(v[c.permitted]),
      unfilled: num(v[c.unfilled]),
      fullUsd: num(v[c.fullUsd]),
      permittedUsd: num(v[c.permittedUsd]),
      shortfallPct: num(v[c.shortfall]),
      status: String(v[c.status] ?? ''),
    };
  });
}

/** Plain words for the API's pool errors; anything else is shown as the API gave it. */
export function poolError(message: string): string {
  if (/tick ranges are unavailable|reserves, fee/i.test(message))
    return 'CoinGecko does not publish this pool’s reserves or tick ranges, so its depth cannot be measured. Constant-product pools (Raydium CPMM) can be.';
  if (/Expected a Solana pool address/i.test(message)) return 'That is not a Solana pool address.';
  if (/did not return the requested Solana pool|404/i.test(message)) return 'CoinGecko has no Solana pool at that address.';
  return message;
}
