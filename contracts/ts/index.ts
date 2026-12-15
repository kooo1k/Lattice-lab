// Lattice shared contracts. FROZEN: changes go through docs/contract-requests.md.
// Mirrors contracts/python/lattice_contracts/models.py field for field (camelCase here, snake_case in Python; the API emits camelCase).

export type Iso = string; // ISO 8601 UTC timestamp, e.g. "2026-12-11T14:31:00Z"
export type Point = [Iso, number];

export type SourceId = 'coingecko' | 'fred' | 'nyfed' | 'treasury' | 'fed_h41' | 'solana' | 'derived';

export interface CleaningStep {
  kind: 'gap_fill' | 'outlier_cap' | 'cross_pool_gap' | 'wash_trade_filter' | 'thin_pool_filter' | 'honeypot_exclude' | 'calendar_align';
  count: number;
  detail: string; // plain sentence: what was changed and why
}

export interface Provenance {
  source: SourceId;
  endpoint: string; // e.g. "/onchain/networks/solana/pools/{address}/ohlcv/hour"
  fetchedAt: Iso;
  asOf: Iso;
  cleaning: CleaningStep[];
  sample?: boolean; // true for fixtures and synthetic data; UI must label it
}

export type AssetClass = 'crypto' | 'solana_token' | 'tokenized_stock' | 'tokenized_commodity' | 'rate' | 'liquidity' | 'fx';
export type Calendar = '24x7' | 'nyse' | 'release';

export interface Instrument {
  id: string; // stable internal id, e.g. "btc", "nvdax", "us10y_real", "reserves"
  symbol: string; // display, e.g. "BTC", "NVDAx", "US10Y_real"
  name: string;
  assetClass: AssetClass;
  calendar: Calendar;
  ids: { coingecko?: string; solanaMint?: string; fred?: string; underlying?: string };
}

export type Freq = '1h' | '1d' | '1w';
export type Field = 'price' | 'return' | 'level' | 'yield' | 'volume' | 'liquidity';

export interface Series {
  instrumentId: string;
  field: Field;
  freq: Freq;
  points: Point[];
  provenance: Provenance;
}

export type Placement = 'pane' | 'overlay' | 'lens' | 'test';
export type Category = 'time_series' | 'overlay' | 'lens' | 'test' | 'risk' | 'onchain';

export interface StudyInput {
  name: string;
  kind: 'instrument' | 'window' | 'number' | 'choice';
  default?: string | number;
  options?: string[];
}

export interface StudyDef {
  id: string; // e.g. "rolling_beta"
  name: string;
  category: Category;
  placement: Placement;
  question: string; // the question it answers, one sentence
  method: string; // short method line, e.g. "OLS · Newey-West · 95% CI"
  inputs: StudyInput[];
}

export type Verdict = 'significant' | 'weak' | 'not_significant' | 'unstable' | 'passes' | 'fails' | 'conditional';

export interface Stat {
  name: string;
  value: number;
  ci?: [number, number];
  p?: number;
  q?: number; // false-discovery adjusted
}

export interface Assumption { name: string; ok: boolean; detail: string }

export interface MethodInfo {
  model: string; // registry id
  version: string;
  formula?: string; // plain text or simple TeX
  assumptions: Assumption[];
}

export interface Band { lo: Point[]; hi: Point[] }
export interface PaneLine { name: string; points: Point[]; band?: Band; axis?: 'left' | 'right' }

export interface PanePayload {
  kind: 'pane';
  title: string;
  lines: PaneLine[];
  refLines?: { value: number; label: string }[];
}

export interface OverlayPayload {
  kind: 'overlay';
  shading?: { from: Iso; to: Iso; state: 'calm' | 'normal' | 'stressed'; probability?: number }[];
  markers?: { t: Iso; label: string; kind: 'event' | 'break' }[];
  lines?: PaneLine[];
}

export type LensKind = 'scatter' | 'distribution' | 'surface3d' | 'eigen' | 'heatmap' | 'fan' | 'leadlag' | 'table';

// Lens data shapes (one per LensKind):
// scatter:      { points: {x:number,y:number,group:string}[], fits: {group:string,slope:number,intercept:number,ci:[number,number]}[] }
// distribution: { bins: {lo:number,hi:number,count:number}[], fits: {name:string,points:[number,number][]}[], markers: {name:string,value:number}[] }
// surface3d:    { x: string[], y: number[], z: number[][], xLabel:string, yLabel:string, zLabel:string }
// eigen:        { eigenvalues:number[], mpEdge:number, mpDensity:[number,number][] }
// heatmap:      { labels:string[], matrix:number[][], significant:boolean[][], order?:number[] }
// fan:          { t: string[], p05:number[], p25:number[], p50:number[], p75:number[], p95:number[] }
// leadlag:      { lags:number[], corr:number[], band:number }
// table:        { columns:string[], rows:(string|number|null)[][] }
export interface LensPayload { kind: 'lens'; lens: LensKind; title: string; data: Record<string, unknown> }

export interface TestPayload {
  kind: 'test';
  question: string;
  statistic: { name: string; value: number };
  p?: number;
  q?: number;
  verdict: Verdict;
  note?: string;
  lagEffects?: Array<{ lag: number; beta: number; ciLow: number; ciHigh: number; selected: boolean }>;
}

export interface ModelPayload {
  kind: 'model';
  spec: {
    y: string;
    terms: Array<{ id: string; label: string; role: 'regressor' | 'interaction' | 'regime' }>;
    estimator: 'OLS' | 'HAC';
    hacLags: number;
    regime: 'all' | 'calm' | 'stressed';
  };
  coefficients: Array<{ term: string; label: string; estimate: number; se: number; t: number;
    p: number; ciLow: number; ciHigh: number }>;
  fit: { n: number; r2: number; adjR2: number; sigma: number; aic: number; bic: number };
  series: Array<{ date: Iso; y: number; x: Record<string, number>; fitted: number;
    piLow: number; piHigh: number; stdResid: number | null; regime: 'calm' | 'normal' | 'stressed' | null;
    rollingBeta: number | null; rollingLow: number | null; rollingHigh: number | null }>;
  diagnostics: Array<{ id: string; label: string; stat: number | null; p: number | null;
    pass: boolean | null; detail: string }>;
  acf: Array<{ lag: number; value: number }>;
  acfBound: number;
  qq: Array<{ theoretical: number; sample: number }>;
  placebo: { observed: number; shuffled: number[]; p: number };
  walkForward: { points: Array<{ date: Iso; predicted: number; actual: number; hit: boolean }>;
    rate: number | null; ciLow: number | null; ciHigh: number | null; p: number | null };
  comparison: Array<{ model: string; terms: string[]; r2: number; aic: number; deltaAic: number }>;
  finding: string;
  regimeCounts?: RegimeCounts;
  exposure?: PositionExposure;
}

export interface RegimeCounts { calm: number; normal: number; stressed: number }
export interface PositionExposure { tradeSizeUsd: number; accountSizeUsd: number; accountSharePct: number; label: string }
export interface StudyRefusal {
  reason: string;
  observationCount: number;
  minimumRequired: number;
  regime?: string;
  regimeCounts?: RegimeCounts;
}

export interface StudyResult {
  studyId: string;
  params: Record<string, string | number>;
  range: { from: Iso; to: Iso };
  verdict?: Verdict;
  stats: Stat[];
  payload: PanePayload | OverlayPayload | LensPayload | TestPayload | ModelPayload;
  method: MethodInfo;
  provenance: Provenance[];
  pythonSnippet?: string; // "Copy as Python"
  refusal?: StudyRefusal;
}

export interface HypothesisSpec {
  claim: string;
  cause: { instrumentId: string; transform: 'level' | 'diff' | 'return' | 'weekend_return' };
  effect: { instrumentId: string; transform: 'level' | 'diff' | 'return' | 'monday_gap'; horizon: string };
  direction: 'same' | 'opposite' | 'any';
  sample: { from: Iso; to: Iso; freq: Freq };
  alpha: number;
}

export interface HypothesisResult {
  id: string;
  spec: HypothesisSpec;
  tests: StudyResult[];
  overall: Verdict;
  passed: number;
  total: number;
  wouldChange: string[];
  leadLag?: LensPayload;
  blinkUrl?: string;
}

export interface Holding { instrumentId: string; symbol: string; amount: number; valueUsd: number | null; priced: boolean }
export interface Portfolio { wallet: string; holdings: Holding[]; totalUsd: number; provenance: Provenance[] }

export interface SourceHealth {
  source: SourceId;
  status: 'live' | 'degraded' | 'down' | 'not_connected' | 'snapshot' | 'not_in_snapshot';
  capturedAt?: Iso | null;
  lastSuccess: Iso | null;
  freshnessSeconds: number | null;
  usagePct: number | null;
  feeds: string[];
}
