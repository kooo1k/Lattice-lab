import type {
  HypothesisResult,
  HypothesisSpec,
  Freq,
  Field,
  Instrument,
  Iso,
  Series,
  SourceHealth,
  StudyDef,
  StudyResult,
} from '@contracts';
import type { LoggedCall } from './apiCalls';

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
      return new ApiError(status, String(e.code ?? 'http_' + status), String(e.message ?? 'Request failed'), path);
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (!API_CONFIGURED) throw new ApiError(0, 'not_configured', 'The API address is not set (NEXT_PUBLIC_API_URL)', path);
  let res: Response;
  try {
    res = await fetch(API_URL + path, {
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
  if (!res.ok) throw toApiError(res.status, body, path.split('?')[0]);
  return body as T;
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
}

export interface SeriesQuery {
  ids: string[];
  field: Field;
  freq: Freq;
  from?: Iso;
  to?: Iso;
}

export const api = {
  health: () => request<{ ok: boolean; version: string; dataMode?: 'live' | 'fixtures' | 'snapshot' | string; snapshotAt?: string | null }>('/health'),
  instruments: () => request<Instrument[]>('/instruments'),
  studies: () => request<StudyDef[]>('/studies'),
  runStudy: (req: RunRequest) =>
    request<StudyResult>('/studies/run', { method: 'POST', body: JSON.stringify(req) }),
  runBatch: (items: RunRequest[]) =>
    request<StudyResult[]>('/studies/run-batch', { method: 'POST', body: JSON.stringify({ items }) }),
  series: (q: SeriesQuery) => {
    const p = new URLSearchParams({ ids: q.ids.join(','), field: q.field, freq: q.freq });
    if (q.from) p.set('from', q.from);
    if (q.to) p.set('to', q.to);
    return request<Series[]>('/series?' + p.toString());
  },
  sources: () => request<SourceHealth[]>('/sources'),
  onchainScreen: (query: string) => request<StudyResult>(`/onchain/screen?${query}`),
  sourceCalls: (screen: string) =>
    request<LoggedCall[]>(`/sources/calls?screen=${encodeURIComponent(screen)}`),
  parseHypothesis: (claim: string) =>
    request<HypothesisSpec>('/hypothesis/parse', { method: 'POST', body: JSON.stringify({ claim }) }),
  authSolana: (body: { wallet: string; message: string; signature: string }) =>
    request<{ token: string }>('/auth/solana', { method: 'POST', body: JSON.stringify(body) }),
  runHypothesis: (spec: HypothesisSpec) =>
    request<HypothesisResult>('/hypothesis/run', { method: 'POST', body: JSON.stringify(spec) }),
  /** Every recorded run in a workspace, newest first, with its workspace-corrected q (RL-02). */
  ledger: (workspaceId: string, limit = 500) => request<LedgerResponse>(`/ledger?workspaceId=${encodeURIComponent(workspaceId)}&limit=${limit}`),
  /** The archived result saved under a reproducibility key. */
  rerun: (reproducibilityKey: string) => request<StudyResult>('/studies/rerun', { method: 'POST', body: JSON.stringify({ reproducibilityKey }) }),
};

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
}

export interface LedgerResponse {
  workspaceId: string;
  testCount: number;
  runs: LedgerRun[];
}
