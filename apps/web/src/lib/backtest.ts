// Backtest page (v4): the requests behind it and the plain-words reading of what the API returns. Nothing here
// estimates anything; it names, orders and labels the signal_backtest and execution_cost results.
import type { StudyResult } from '@contracts';
import type { RunRequest, WeekendAsset } from './api';
import { WEEKEND_MODEL, weekendModel } from './modelFit';

/** The weekend strategy for one tokenized stock, named and pooled from the API's asset list (GET /weekend/assets). */
export interface StrategySpec {
  asset: string;
  symbol: string;
  y: string;
  x: string;
  yLabel: string;
  xLabel: string;
  pool: string | null;
  poolLabel: string | null;
  /** Why there is no pool to trade, in the API's words ("no on-chain pool"). */
  poolUnavailableReason: string | null;
  from: string;
}

export function strategyFor(a: WeekendAsset): StrategySpec {
  const m = weekendModel(a.asset, { symbol: a.symbol, underlying: a.underlying });
  return {
    asset: a.asset,
    symbol: a.symbol,
    y: m.y,
    x: `${a.asset}_weekend_move`,
    yLabel: m.yLabel,
    xLabel: m.terms[0].label ?? a.symbol,
    pool: a.poolAddress ?? null,
    poolLabel: a.poolLabel ?? null,
    poolUnavailableReason: a.poolAddress ? null : (a.poolUnavailableReason ?? 'no on-chain pool'),
    from: WEEKEND_MODEL.from,
  };
}

const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function backtestRequest(spec: Pick<StrategySpec, 'y' | 'x' | 'pool' | 'from'>, now = Date.now()): RunRequest {
  const day = Math.floor(now / 86_400_000) * 86_400;
  return {
    studyId: 'signal_backtest',
    params: { y: spec.y, x: spec.x, pool: spec.pool },
    range: { from: spec.from, to: iso(day) },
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
  /** The run at two cost levels: the pool fee only, and the fee plus the 95% impact bound (the headline figures). */
  costRange: CostRange | null;
  /** Trade size and starting equity, from the run's parameters. */
  exposure: { notionalUsd: number | null; capitalUsd: number | null; positionFraction: number | null; label: string | null };
}

export interface CostLevel {
  label: string;
  referenceCostBps: number | null;
  totalReturnPct: number | null;
  totalReturnCi: [number, number] | null;
  sharpe: number | null;
  sharpeCi: [number, number] | null;
  hitRate: number | null;
  hitRateCi: [number, number] | null;
  roundTrips: number | null;
  verdict: StudyResult['verdict'] | null;
  finding: string | null;
  /** The API flags a loss at this level as cost-driven: no edge before costs, a fully negative interval after. */
  costDriven: boolean;
}
export interface CostRange {
  lower: CostLevel;
  upper: CostLevel;
  referenceNotionalUsd: number | null;
  sizeNote: string | null;
  verdict: StudyResult['verdict'] | null;
  /** The API's wording across both levels, e.g. "no edge at either cost level". */
  finding: string | null;
  costDriven: boolean;
}

function level(v: unknown): CostLevel | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return {
    label: typeof o.label === 'string' ? o.label : '',
    referenceCostBps: num(o.referenceCostBps),
    totalReturnPct: num(o.totalReturnPct),
    totalReturnCi: pair(o.totalReturnCi),
    sharpe: num(o.sharpe),
    sharpeCi: pair(o.sharpeCi),
    hitRate: num(o.hitRate),
    hitRateCi: pair(o.hitRateCi),
    roundTrips: num(o.roundTrips),
    verdict: typeof o.verdict === 'string' ? (o.verdict as StudyResult['verdict']) : null,
    finding: typeof o.finding === 'string' ? o.finding : null,
    costDriven: o.costDriven === true,
  };
}
function costRange(v: unknown): CostRange | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const lower = level(o.lower);
  const upper = level(o.upper);
  if (!lower || !upper) return null;
  return {
    lower,
    upper,
    referenceNotionalUsd: num(o.referenceNotionalUsd),
    sizeNote: typeof o.sizeNote === 'string' ? o.sizeNote : null,
    verdict: typeof o.verdict === 'string' ? (o.verdict as StudyResult['verdict']) : null,
    finding: typeof o.finding === 'string' ? o.finding : null,
    costDriven: o.costDriven === true,
  };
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

/** What 1× costs means, in the API's words: the upper cost level's label and its per-leg quote at the reference
 * size; for a fixed scenario, the API's cost basis. */
export function costLabel(d: Pick<BacktestData, 'fixedCostBps' | 'costMethod' | 'costBasis' | 'costRange'>): string {
  const u = d.costRange?.upper;
  if (u?.label && u.referenceCostBps != null)
    return `1× = ${u.label.toLowerCase()}, ${fmtBps(u.referenceCostBps)} bp per leg${d.costRange?.referenceNotionalUsd ? ` at $${Math.round(d.costRange.referenceNotionalUsd).toLocaleString('en-US')}` : ''}`;
  return d.costBasis ?? `1× = ${d.costMethod || 'measured pool costs'}`;
}
export const fmtBps = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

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
    costRange: costRange(d.costRange),
    exposure: {
      notionalUsd: num(r.params?.notionalUsd),
      capitalUsd: num(r.params?.capitalUsd),
      positionFraction: num(r.params?.positionFraction),
      label: d.exposure && typeof (d.exposure as Record<string, unknown>).label === 'string' ? ((d.exposure as Record<string, unknown>).label as string) : null,
    },
  };
}


export interface CostReading {
  method: string;
  impactPct: number | null;
  ciPct: [number, number] | null;
  notionalUsd: number;
  trades: number | null;
  asOf: string | null;
  /** The pool's swap fee per leg; null when it could not be read (feeReason says why). */
  feeBps: number | null;
  feeReason: string | null;
  /** Price impact bound per leg, and fee plus impact, in basis points. */
  impactBoundBps: number | null;
  appliedCostBoundBps: number | null;
  /** The API's own labels: the cost breakdown, the impact bound, why the point estimate is missing, and its finding. */
  costLabel: string | null;
  boundLabel: string | null;
  unavailableReason: string | null;
  finding: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** The execution-cost result as the API labels it. */
export function costReading(r: StudyResult): CostReading | null {
  if (r.studyId !== 'execution_cost' || r.payload.kind !== 'lens') return null;
  const d = r.payload.data as Record<string, unknown>;
  const row = Array.isArray(d.rows) ? (d.rows[0] as unknown[]) : null;
  if (!row) return null;
  return {
    method: String(row[1] ?? ''),
    impactPct: num(row[4]),
    ciPct: num(row[5]) != null && num(row[6]) != null ? [row[5] as number, row[6] as number] : null,
    notionalUsd: num(row[2]) ?? 0,
    trades: num(d.trades),
    asOf: str(d.asOf),
    feeBps: d.feeKnown === false ? null : num(d.feeBps),
    feeReason: str(d.feeReason),
    impactBoundBps: num(d.impactBoundBps),
    appliedCostBoundBps: num(d.appliedCostBoundBps),
    costLabel: str(d.costLabel),
    boundLabel: str(d.boundLabel),
    unavailableReason: str(d.unavailableReason),
    finding: str(d.finding),
  };
}

/** The API's refusal in plain words, with the part a reader can act on. */
export function refusalWords(error: string): { title: string; detail: string } {
  const msg = error.replace(/^[a-z_]+:\s*/i, '').replace(/^insufficient_data:\s*/i, '');
  if (/look-ahead: pool costs must be observed before/i.test(error))
    return {
      title: 'No pool cost from before the first held-out trade',
      detail:
        'The API only charges costs measured before a trade is entered, and the earliest record it has for this pool is later than the first weekend the strategy would trade. Running it with today’s costs would look ahead, so it refuses.',
    };
  if (/must match the traded asset/i.test(error)) return { title: 'This pool does not trade the strategy’s asset', detail: msg };
  if (/at least 21 ordered pool trades/i.test(error))
    return { title: 'Too few recorded trades in this pool', detail: 'An impact interval needs at least 21 ordered trades in the pool’s recorded window; fewer were observed before the data cut-off.' };
  if (/outside the requested range/i.test(error)) return { title: 'No pool record in this period', detail: msg };
  return { title: 'The API did not return a result', detail: msg };
}
