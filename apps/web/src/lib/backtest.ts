// Backtest page (v4): the requests behind it and the plain-words reading of what the API returns. Nothing here
// estimates anything; it names, orders and labels the signal_backtest and execution_cost results.
import type { StudyResult } from '@contracts';
import type { RunRequest } from './api';
import { WEEKEND_MODEL } from './modelFit';

export interface BacktestPool {
  address: string;
  label: string;
  /** What the pool trades, for the strategy sentence. */
  asset: string;
}

/** The traded pools the API records. NVDAx / USDC carries the weekend strategy; SOL / USDC is the cost comparison. */
export const BACKTEST_POOLS: readonly BacktestPool[] = [
  { address: '49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6', label: 'NVDAx / USDC · Raydium (CLMM)', asset: 'NVDAx' },
  { address: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', label: 'SOL / USDC · Orca', asset: 'SOL' },
];

export const STRATEGY = {
  name: 'Weekend gap strategy',
  y: WEEKEND_MODEL.y,
  x: 'nvdax_weekend_move',
  pool: BACKTEST_POOLS[0].address,
  from: WEEKEND_MODEL.from,
  /** In plain words, as the API's backtest runs it (signal_backtest, weekly cadence). */
  words:
    'Each Monday at 08:00 ET, forecast the move from the last pre-open NVDAx price to the Monday open, using a regression fitted only on earlier weekends. If the forecast is positive, buy NVDAx in its Solana pool at the next observed price and sell at the Monday open; otherwise stay in cash. Every trade pays a cost at entry and at exit; which cost is stated with the result.',
};

const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function backtestRequest(now = Date.now()): RunRequest {
  const day = Math.floor(now / 86_400_000) * 86_400;
  return {
    studyId: 'signal_backtest',
    params: { y: STRATEGY.y, x: STRATEGY.x, pool: STRATEGY.pool },
    range: { from: STRATEGY.from, to: iso(day) },
    workspaceId: 'weekend',
  };
}

export function costRequest(pool: string, notionalUsd = 1000, now = Date.now()): RunRequest {
  const day = Math.floor(now / 86_400_000) * 86_400;
  return { studyId: 'execution_cost', params: { pool, notionalUsd }, range: { from: iso(day - 30 * 86_400), to: iso(day) } };
}

export interface EquityPoint {
  date: string;
  equity: number;
  drawdownPct: number;
}

export interface Trade {
  entry: string;
  exit: string;
  signalAt: string;
  trainingThrough: string;
  forecastPct: number;
  grossReturnPct: number;
  notionalUsd: number;
  entryCostUsd: number;
  exitCostUsd: number;
  pnlUsd: number;
}

export interface BacktestData {
  equity: EquityPoint[];
  trades: Trade[];
  totalReturnPct: number;
  totalReturnCi: [number, number] | null;
  sharpe: number | null;
  sharpeCi: [number, number] | null;
  hitRate: number | null;
  hitRateCi: [number, number] | null;
  turnover: number;
  /** Results at 0×, 1× and 2× costs, each with its 95% interval (percent). */
  sensitivity: { costMultiplier: number; totalReturnPct: number; totalReturnCi: [number, number] | null }[];
  heldOut: number;
  costCoverage: boolean;
  pool: string;
  costAsOf: string | null;
  costMethod: string;
  /** The API's sentence for the costs charged (a dated calibration or a labelled fixed scenario). */
  costBasis: string | null;
  fixedCostBps: number | null;
  sampleSize: number | null;
  deflatedSharpe: number | null;
  variantCount: number;
  finding: string;
  /** Monte Carlo resampling; weekly backtests carry it. */
  monteCarlo: MonteCarlo | null;
  /** The API's sentence for the deflation ("1 variant tested, no deflation applied"), when it sends one. */
  deflationNote: string | null;
  deflationApplied: boolean | null;
  direction: 'positive' | 'negative' | null;
  /** Before and after the weekend model's detected break. */
  breakSplit: BreakSplit | null;
  evidenceNote: EvidenceNote | null;
}

export interface SplitSide {
  observations: number;
  trades: number;
  totalReturnPct: number | null;
  totalReturnCi: [number, number] | null;
  sharpe: number | null;
  sharpeCi: [number, number] | null;
  hitRate: number | null;
  hitRateCi: [number, number] | null;
}
export interface BreakSplit {
  date: string;
  p: number | null;
  /** Both sides have enough trades (at least 10) to report returns. */
  sufficient: boolean;
  text: string;
  before: SplitSide;
  after: SplitSide;
}
export interface EvidenceNote {
  text: string;
  measure?: string;
  unit?: string;
  additionalObservations?: number | string | null;
  closestCheck?: { label: string; value: number; threshold: number; direction: 'at_least' | 'at_most' } | null;
}

function side(v: unknown): SplitSide {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return {
    observations: num(o.observations) ?? 0,
    trades: num(o.trades) ?? 0,
    totalReturnPct: num(o.totalReturnPct),
    totalReturnCi: pair(o.totalReturnCi),
    sharpe: num(o.sharpe),
    sharpeCi: pair(o.sharpeCi),
    hitRate: num(o.hitRate),
    hitRateCi: pair(o.hitRateCi),
  };
}
function breakSplit(v: unknown): BreakSplit | null {
  if (!v || typeof v !== 'object') return null;
  const b = v as Record<string, unknown>;
  if (typeof b.date !== 'string') return null;
  return { date: b.date, p: num(b.p), sufficient: b.sufficient === true, text: typeof b.text === 'string' ? b.text : '', before: side(b.before), after: side(b.after) };
}
function evidence(v: unknown): EvidenceNote | null {
  return v && typeof v === 'object' && typeof (v as EvidenceNote).text === 'string' ? (v as EvidenceNote) : null;
}

/** Each trade's return net of both legs' costs, in percent of its size: the API's P&L over the API's size. */
export function tradeReturnsPct(trades: readonly Trade[]): number[] {
  return trades.filter((t) => t.notionalUsd > 0).map((t) => (t.pnlUsd / t.notionalUsd) * 100);
}

/** What 1× costs means. A fixed scenario is the pool fee alone; impact is only included when the API measured it. */
export function costLabel(d: Pick<BacktestData, 'fixedCostBps' | 'costMethod' | 'costBasis'>): string {
  if (d.fixedCostBps != null) return `1× = pool fee ${fmtBps(d.fixedCostBps)} bp per leg; price impact not included`;
  return d.costBasis ?? `1× = ${d.costMethod || 'measured pool costs'}`;
}
const fmtBps = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

/** signal_backtest's payload.data.monteCarlo (QE-25): stationary block bootstrap of the held-out weekly returns. */
export interface FanRow {
  date: string;
  p05: number;
  p25: number;
  median: number;
  p75: number;
  p95: number;
}
export interface MonteCarlo {
  paths: number;
  blockLengthWeeks: number | null;
  equityFan: FanRow[];
  lossProbability: number;
  lossProbabilityCi: [number, number] | null;
  /** Maximum drawdown of each path, as a positive percent from the peak: percentiles and the sorted draws. */
  maxDrawdownPct: { p05: number; median: number; p95: number; samples: number[] };
  detail: string;
}

function monteCarlo(v: unknown): MonteCarlo | null {
  if (!v || typeof v !== 'object') return null;
  const m = v as Record<string, unknown>;
  const fan = Array.isArray(m.equityFan) ? (m.equityFan as FanRow[]).filter((r) => typeof r?.date === 'string' && [r.p05, r.p25, r.median, r.p75, r.p95].every((x) => num(x) != null)) : [];
  const dd = m.maxDrawdownPct as Record<string, unknown> | undefined;
  const samples = dd && Array.isArray(dd.samples) ? (dd.samples as unknown[]).filter((x): x is number => num(x) != null) : [];
  const loss = num(m.lossProbability);
  if (!fan.length || loss == null) return null;
  return {
    paths: num(m.paths) ?? samples.length,
    blockLengthWeeks: num(m.blockLengthWeeks),
    equityFan: fan,
    lossProbability: loss,
    lossProbabilityCi: pair(m.lossProbabilityCi),
    maxDrawdownPct: { p05: num(dd?.p05) ?? NaN, median: num(dd?.median) ?? NaN, p95: num(dd?.p95) ?? NaN, samples },
    detail: typeof m.detail === 'string' ? m.detail : '',
  };
}

/** The deflated Sharpe's label: with one variant there is nothing to deflate for. */
export function deflationWords(variants: number): string {
  return variants <= 1 ? '1 variant tested, no deflation applied' : `Deflated for ${variants} variants tested`;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pair = (v: unknown): [number, number] | null =>
  Array.isArray(v) && v.length === 2 && num(v[0]) != null && num(v[1]) != null ? [v[0] as number, v[1] as number] : null;

/** The backtest's data, or null when the payload is not a backtest table. */
export function backtestData(r: StudyResult | null): BacktestData | null {
  if (!r || r.studyId !== 'signal_backtest' || r.payload.kind !== 'lens') return null;
  const d = r.payload.data as Record<string, unknown>;
  if (!Array.isArray(d.equity) || !Array.isArray(d.trades)) return null;
  return {
    equity: d.equity as EquityPoint[],
    trades: d.trades as Trade[],
    totalReturnPct: num(d.totalReturnPct) ?? 0,
    totalReturnCi: pair(d.totalReturnCi),
    sharpe: num(d.sharpe),
    sharpeCi: pair(d.sharpeCi),
    hitRate: num(d.hitRate),
    hitRateCi: pair(d.hitRateCi),
    turnover: num(d.turnover) ?? 0,
    sensitivity: Array.isArray(d.sensitivity)
      ? (d.sensitivity as Record<string, unknown>[])
          .map((x) => ({ costMultiplier: num(x.costMultiplier) ?? NaN, totalReturnPct: num(x.totalReturnPct) ?? NaN, totalReturnCi: pair(x.totalReturnCi) }))
          .filter((x) => Number.isFinite(x.costMultiplier) && Number.isFinite(x.totalReturnPct))
      : [],
    heldOut: num(d.heldOut) ?? 0,
    costCoverage: d.costCoverage === true,
    pool: String(d.pool ?? ''),
    costAsOf: typeof d.costAsOf === 'string' ? d.costAsOf : null,
    costMethod: String(d.costMethod ?? ''),
    costBasis: typeof d.costBasis === 'string' ? d.costBasis : null,
    fixedCostBps: num(d.fixedCostBps),
    sampleSize: num(d.sampleSize),
    deflatedSharpe: num(d.deflatedSharpe),
    variantCount: num(d.variantCount) ?? 1,
    finding: String(d.finding ?? ''),
    monteCarlo: monteCarlo(d.monteCarlo),
    deflationNote: typeof d.deflationNote === 'string' ? d.deflationNote : null,
    deflationApplied: typeof d.deflationApplied === 'boolean' ? d.deflationApplied : null,
    direction: d.direction === 'positive' || d.direction === 'negative' ? d.direction : null,
    breakSplit: breakSplit(d.breakSplit),
    evidenceNote: evidence(d.evidenceNote),
  };
}

export const COST_SCENARIO: Record<number, string> = { 0: 'No costs (0×)', 1: 'Measured costs (1×)', 2: 'Double costs (2×)' };

export type CostState =
  | { kind: 'ok'; text: string }
  | { kind: 'zero'; text: string }
  | { kind: 'sizes'; text: string }
  | { kind: 'fee'; text: string };

export interface CostReading {
  method: string;
  impactPct: number | null;
  ciPct: [number, number] | null;
  costUsd: number | null;
  notionalUsd: number;
  trades: number | null;
  largestTradeUsd: number | null;
  asOf: string | null;
  states: CostState[];
  /** The pool's swap fee per leg, read on-chain or from pool metadata; null when it could not be read. */
  feeBps: number | null;
  /** The API's bound when impact is indistinguishable from zero, e.g. "at most 16.21 bp (95%)". */
  boundLabel: string | null;
  appliedCostBoundBps: number | null;
  /** The API's one-line reading of the result. */
  finding: string | null;
}

/** The execution-cost result in words: its method, its estimate, and which caveats apply. */
export function costReading(r: StudyResult): CostReading | null {
  if (r.studyId !== 'execution_cost' || r.payload.kind !== 'lens') return null;
  const d = r.payload.data as Record<string, unknown>;
  const row = Array.isArray(d.rows) ? (d.rows[0] as unknown[]) : null;
  if (!row) return null;
  const notional = num(row[2]) ?? 0;
  const slope = r.stats.find((s) => s.name === 'Impact per USD');
  const largest = num(d.largestTradeUsd);
  const states: CostState[] = [];
  const bound = typeof d.boundLabel === 'string' ? d.boundLabel : null;
  if (bound) states.push({ kind: 'zero', text: `Impact not distinguishable from zero at this size: ${bound}.` });
  else if (slope?.ci && slope.ci[0] <= 0)
    states.push({ kind: 'zero', text: 'Not distinguishable from zero: the impact-per-dollar interval includes zero, so the cost shown is the fee plus a capped upper scenario.' });
  if (largest != null && notional > largest)
    states.push({ kind: 'sizes', text: `Insufficient trade sizes: the largest recorded trade is $${Math.round(largest).toLocaleString('en-US')}, below this $${Math.round(notional).toLocaleString('en-US')} trade.` });
  if (d.feeKnown === false) states.push({ kind: 'fee', text: 'Fee unknown: the estimate is price impact only.' });
  if (!states.length) states.push({ kind: 'ok', text: 'Calibrated: the interval excludes zero and this size is within the recorded trades.' });
  return {
    method: String(row[1] ?? ''),
    impactPct: num(row[4]),
    ciPct: num(row[5]) != null && num(row[6]) != null ? [row[5] as number, row[6] as number] : null,
    costUsd: num(row[3]),
    notionalUsd: notional,
    trades: num(d.trades),
    largestTradeUsd: largest,
    asOf: typeof d.asOf === 'string' ? d.asOf : null,
    states,
    feeBps: d.feeKnown === false ? null : num(d.feeBps),
    boundLabel: bound,
    appliedCostBoundBps: num(d.appliedCostBoundBps),
    finding: typeof d.finding === 'string' ? d.finding : null,
  };
}

/** The API's refusal in plain words, with the part a reader can act on. */
export function refusalWords(error: string): { title: string; detail: string } {
  const msg = error.replace(/^[a-z_]+:\s*/i, '').replace(/^insufficient_data:\s*/i, '');
  if (/look-ahead: pool costs must be observed before/i.test(error))
    return {
      title: 'No pool cost from before the first held-out trade',
      detail:
        'The API only charges costs measured before a trade is entered, and the earliest NVDAx / USDC pool record it has is later than the first weekend the strategy would trade. Running it with today’s costs would look ahead, so it refuses.',
    };
  if (/must match the traded asset/i.test(error)) return { title: 'This pool does not trade the strategy’s asset', detail: msg };
  if (/at least 21 ordered pool trades/i.test(error))
    return { title: 'Too few recorded trades in this pool', detail: 'An impact interval needs at least 21 ordered trades in the pool’s recorded window; fewer were observed before the data cut-off.' };
  if (/outside the requested range/i.test(error)) return { title: 'No pool record in this period', detail: msg };
  return { title: 'The API did not return a result', detail: msg };
}
