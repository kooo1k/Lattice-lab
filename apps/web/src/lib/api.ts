import type {
  Provenance,
  HypothesisResult,
  HypothesisSpec,
  Freq,
  Field,
  Instrument,
  Iso,
  Portfolio,
  Series,
  SourceHealth,
  StudyDef,
  StudyResult,
} from '@contracts';
import type { LoggedCall } from './apiCalls';
import { visitorId } from './visitor';
import { waitToRetry, withRequestSlot } from './requestQueue';

/**
 * The Lattice API's address, from NEXT_PUBLIC_API_URL only (inlined at build time). Locally `next dev` reads it from
 * .env.development; a deployment sets it in the host's environment. With no address, requests fail clearly
 * instead of guessing one.
 */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? '').trim().replace(/\/$/, '');
export const API_CONFIGURED = API_URL !== '';

/** An error from the Lattice API, normalised from `{ error: { code, message } }` (contract) or FastAPI's `{ detail }`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function toApiError(status: number, body: unknown, path: string): ApiError {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    const inner = (b.error ?? b.detail) as unknown;
    if (inner && typeof inner === 'object') {
      const e = inner as Record<string, unknown>;
      const code = String(e.code ?? 'http_' + status);
      const message = code === 'invalid_workspace' ? 'The API did not accept this browser’s workspace.' : String(e.message ?? 'Request failed');
      return new ApiError(status, code, message, path);
    }
    if (typeof inner === 'string') return new ApiError(status, 'http_' + status, inner, path);
  }
  return new ApiError(status, 'http_' + status, `Request failed with HTTP ${status}`, path);
}

/** One line for a user: what failed and why. */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) return `${err.path} returned ${err.status} (${err.code}): ${err.message}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Longest wait for one API answer. */
const REQUEST_TIMEOUT_MS = 120_000;

const BUSY_RETRIES = 4;

/** Retry-After can contain seconds or an HTTP date. */
export function retryDelayMs(header: string | null): number {
  const value = header?.trim();
  if (!value) return 2000;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isNaN(seconds) ? 2000 : Math.min(15, Math.max(1, seconds)) * 1000;
}

/** Filled by request() with the API's data-mode header (live, snapshot, fixtures) when a caller needs it. */
interface ResponseMeta {
  dataMode: string | null;
}

async function sendRequest(path: string, init?: RequestInit) {
  let res: Response;
  try {
    res = await fetch(API_URL + path, {
      // An API that accepts the connection but never answers ends as "not answering", not as an endless spinner.
      // The API's own study limit is 45 s, so this only trips when the API is stuck.
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...init,
      // Only bodies need a content type; leaving it off GETs avoids a CORS preflight per request.
      headers: { ...(init?.body != null ? { 'Content-Type': 'application/json' } : {}), ...(init?.headers ?? {}) },
    });
  } catch {
    throw new ApiError(0, 'network', `Cannot reach the API at ${API_URL}`, path);
  }
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { res, body };
}

const PROTECTED_STUDIES = new Set(['/studies/run', '/studies/run-batch', '/studies/rerun']);

async function request<T>(path: string, init?: RequestInit, meta?: ResponseMeta): Promise<T> {
  if (!API_CONFIGURED) throw new ApiError(0, 'not_configured', 'The API address is not set (NEXT_PUBLIC_API_URL)', path);
  const endpoint = path.split('?')[0];
  const protectedRequest = init?.method === 'POST'
    ? PROTECTED_STUDIES.has(endpoint)
    : endpoint.startsWith('/portfolio/');
  const send = () => sendRequest(path, init);
  let busyRetries = 0;
  let retriedTimeout = false;
  for (;;) {
    const { res, body } = await (protectedRequest ? withRequestSlot(send) : send());
    if (res.ok) {
      if (meta) meta.dataMode = res.headers.get('X-Lattice-Data-Mode');
      return body as T;
    }

    const error = toApiError(res.status, body, endpoint);
    const busy = error.status === 429 ||
      (error.status === 503 && (error.code === 'study_queue_full' || error.code === 'session_capacity'));
    if (busy && busyRetries < BUSY_RETRIES) {
      busyRetries += 1;
    } else if (error.status === 504 && !retriedTimeout) {
      retriedTimeout = true;
    } else {
      throw error;
    }
    await waitToRetry(retryDelayMs(res.headers.get('Retry-After')));
  }
}

export interface Range {
  from: Iso;
  to: Iso;
}

export interface RunRequest {
  studyId: string;
  params: Record<string, unknown>;
  range: Range;
  /** The workspace whose research ledger records this run (workspace-corrected q values, backtest variants). */
  workspaceId?: string;
  /** The user's hypothesis in their own words, stored with the run in the ledger (at most 500 characters). */
  hypothesis?: string;
  /**
   * Whether the ledger records this run: true only for deliberate runs (Run model, Run tests, Signal check); studies
   * a page runs on load send false. Unset means false.
   */
  record?: boolean;
}

export interface SeriesQuery {
  ids: string[];
  field: Field;
  freq: Freq;
  from?: Iso;
  to?: Iso;
}

/** Scripted checks (e2e, screenshots) set this so their runs go to a separate research ledger, never the user's. */
export const LEDGER_OVERRIDE_KEY = 'lattice.ledgerWorkspace';
export function ledgerOverride(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const v = window.localStorage.getItem(LEDGER_OVERRIDE_KEY);
    return v && /^[a-z0-9_-]{1,40}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
function scopedWorkspace(base: string): string {
  const visitor = visitorId();
  return visitor ? `${base}.${visitor}` : base;
}

const inLedger = <T extends { workspaceId?: string }>(req: T, base = ledgerOverride() ?? req.workspaceId): T => {
  return base ? { ...req, workspaceId: scopedWorkspace(base) } : req;
};

/** A tokenized stock with weekend trading, as GET /weekend/assets lists it. */
export interface WeekendAsset {
  asset: string;
  symbol: string;
  name: string;
  underlying: string;
  weekendCount: number;
  activeWeekendCount: number;
  eligible: boolean;
  strongVerdictReady: boolean;
  ineligibleReason: string | null;
  /** The asset's Solana pool, or the API's reason there is none ("no on-chain pool"). */
  poolAddress?: string | null;
  poolLabel?: string | null;
  poolUnavailableReason?: string | null;
  feeBps?: number | null;
  feeKnown?: boolean;
  provenance?: { asOf?: string; fetchedAt?: string };
}
export interface MacroEvent {
  id: string;
  type: string;
  name: string;
  date: string;
  timestamp: string;
  releaseTimeEt: string;
  scheduled: boolean;
  source: string;
}
export interface MacroEvents {
  asOf: string | null;
  events: MacroEvent[];
  /** Where the release dates were read from. */
  provenance?: Provenance[];
}

export interface WeekendAssets {
  minWeekends: number;
  strongVerdictMinWeekends: number;
  asOf: string | null;
  eligibleCount: number;
  assets: WeekendAsset[];
}

export const api = {
  health: () => request<{ ok: boolean; version: string; dataMode?: 'live' | 'fixtures' | 'snapshot' | string; snapshotAt?: string | null }>('/health'),
  instruments: () => request<Instrument[]>('/instruments'),
  demoStudies: () => request<Partial<Record<'macroModel' | 'compass', RunRequest>>>('/demo/studies'),
  studies: () => request<StudyDef[]>('/studies'),
  runStudy: (req: RunRequest) =>
    request<StudyResult>('/studies/run', { method: 'POST', body: JSON.stringify(inLedger({ ...req, record: req.record ?? false })) }),
  shareStudy: (result: StudyResult) => {
    const params = { ...result.params };
    delete params.workspaceId;
    return request<{ id: string; blinkUrl: string }>('/studies/share', { method: 'POST', body: JSON.stringify({ ...result, params }) });
  },
  runBatch: (items: RunRequest[]) => {
    const body: { items: RunRequest[]; workspaceId?: string } = {
      items: items.map((item) => ({
        ...item,
        ...(item.workspaceId ? { workspaceId: scopedWorkspace(item.workspaceId) } : {}),
        record: item.record ?? false,
      })),
    };
    return request<StudyResult[]>('/studies/run-batch', { method: 'POST', body: JSON.stringify(inLedger(body)) });
  },
  weekendAssets: () => request<WeekendAssets>('/weekend/assets'),
  series: (q: SeriesQuery) => {
    const p = new URLSearchParams({ ids: q.ids.join(','), field: q.field, freq: q.freq });
    if (q.from) p.set('from', q.from);
    if (q.to) p.set('to', q.to);
    return request<Series[]>('/series?' + p.toString());
  },
  sources: () => request<SourceHealth[]>('/sources'),
  /** A wallet's current holdings. live: the API read the balances now rather than from the recorded snapshot. */
  portfolio: async (wallet: string): Promise<{ portfolio: Portfolio; live: boolean }> => {
    const meta: ResponseMeta = { dataMode: null };
    const portfolio = await request<Portfolio>(`/portfolio/${encodeURIComponent(wallet)}`, undefined, meta);
    return { portfolio, live: meta.dataMode === 'live' };
  },
  /** US macro release dates (CPI, FOMC, payrolls), past and scheduled, with their release time in New York. */
  events: (from?: string) => request<MacroEvents>(`/events${from ? `?from=${encodeURIComponent(from)}` : ''}`),
  onchainScreen: (query: string, workspaceId = 'onchain') => {
    const ws = scopedWorkspace(ledgerOverride() ?? workspaceId);
    return request<StudyResult>(`/onchain/screen?${query}&workspaceId=${encodeURIComponent(ws)}&record=false`);
  },
  sourceCalls: (screen: string) =>
    request<LoggedCall[]>(`/sources/calls?screen=${encodeURIComponent(screen)}`),
  /** The whole upstream call log, every screen. */
  allSourceCalls: () => request<LoggedCall[]>('/sources/calls'),
  /** Every upstream endpoint the API can use, by provider and purpose, with its recorded call count. */
  sourceCatalogue: () => request<SourceCatalogue>('/sources/catalogue'),
  authSolana: (body: { wallet: string; message: string; signature: string }) =>
    request<{ token: string }>('/auth/solana', { method: 'POST', body: JSON.stringify(body) }),
  runHypothesis: (spec: HypothesisSpec, workspaceId: string, record = false) =>
    request<HypothesisResult>(`/hypothesis/run?workspaceId=${encodeURIComponent(scopedWorkspace(ledgerOverride() ?? workspaceId))}`, { method: 'POST', body: JSON.stringify({ ...spec, record }) }),
  /** Every recorded run in a workspace, newest first, with its workspace-corrected q (RL-02). */
  ledger: (workspaceId: string, limit = 500) => request<LedgerResponse>(`/ledger?workspaceId=${encodeURIComponent(scopedWorkspace(ledgerOverride() ?? workspaceId))}&limit=${limit}`),
  /** The archived result saved under a reproducibility key. */
  rerun: (reproducibilityKey: string, workspaceId: string) =>
    request<StudyResult>('/studies/rerun', { method: 'POST', body: JSON.stringify(inLedger({ reproducibilityKey, workspaceId })) }),
};

export interface CatalogueEndpoint {
  endpoint: string;
  purpose: string;
  count: number;
}

export interface SourceCatalogue {
  /** What the counts are: responses held in the snapshot, calls made while capturing it, or calls since the API started. */
  countBasis: 'archive_responses' | 'capture_calls' | 'recent_calls' | string;
  snapshotAt: string | null;
  groups: { source: string; group: string; endpoints: CatalogueEndpoint[] }[];
}

export interface LedgerRun {
  id: number;
  studyId: string;
  params: Record<string, unknown>;
  dataHash: string;
  codeVersion: string;
  timestamp: string;
  statistic: string | null;
  p: number | null;
  q: number | null;
  verdict: StudyResult['verdict'] | null;
  workspaceQ: number | null;
  reproducibilityKey: string | null;
  /** The latest hypothesis submitted with this test, and the first one. */
  hypothesis?: string | null;
  originalHypothesis?: string | null;
  /** How many times the same test was run again (identical study, parameters and data). */
  rerunCount?: number;
  /** The research question this run answers, as the API keys it: a JSON tuple of outcome, driver and study. */
  question: string | null;
  /** The sample the run used, from its archived result (absent for runs archived before the API kept it). */
  range?: Range | null;
}

export interface LedgerResponse {
  workspaceId: string;
  testCount: number;
  /** The tests in the workspace's correction family (re-runs count once), and how many have q below 0.05. */
  correctionTestCount: number;
  survivorCount: number;
  runs: LedgerRun[];
}
