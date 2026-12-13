// Research ledger (RL-02): how the page reads GET /ledger. The API counts the workspace's tests and corrects each
// test's p for all of them (workspaceQ); this file only groups, names and orders what it returns.
import type { StudyResult } from '@contracts';
import type { LedgerRun } from './api';

/** The level a workspace-corrected q must clear to "survive correction". */
export const ALPHA = 0.05;

/** The API's derived weekend series, by name, where an instrument lookup finds nothing. */
export const DERIVED_NAMES: Record<string, string> = { nvdax_monday_gap: 'NVDA Monday gap', nvdax_weekend_move: 'NVDAx weekend move' };

/** Replaces the derived series ids inside API text with their names. */
export function plainIds(text: string): string {
  let out = text;
  for (const [id, name] of Object.entries(DERIVED_NAMES)) out = out.split(id).join(name);
  return out;
}

const PASS = new Set(['significant', 'passes']);

/** One test per study, parameters, statistic and corrected q: re-running the same test adds a run, not a test (the
 * API gives every run of one test the same workspace q; the same study over another range is another test). */
export function testKey(r: LedgerRun): string {
  return JSON.stringify([r.studyId, r.params, r.statistic, r.workspaceQ]);
}

/** The latest run of each distinct test that carries a workspace-corrected q. */
export function latestTests(runs: readonly LedgerRun[]): LedgerRun[] {
  const seen = new Map<string, LedgerRun>();
  for (const r of runs) if (r.workspaceQ != null && !seen.has(testKey(r))) seen.set(testKey(r), r);
  return [...seen.values()];
}

/** How many of the workspace's tests survive correction, from the latest run of each. */
export function survivors(runs: readonly LedgerRun[]): number {
  return latestTests(runs).filter((r) => (r.workspaceQ as number) < ALPHA).length;
}

export type StageState = 'passed' | 'failed' | 'locked' | 'next';
export interface Stage {
  name: 'Hypothesis' | 'Robustness' | 'Backtest' | 'Paper';
  state: StageState;
  why: string;
}

/**
 * The pipeline for one result. Each stage opens only when the one before it passed:
 * Hypothesis — the run's own verdict passes;
 * Robustness — its p still clears 5% after correcting for every test in the workspace, and no break flags instability;
 * Backtest — a walk-forward backtest in the same workspace returns a passing verdict;
 * Paper — the next step, not built yet.
 */
export function pipeline(run: LedgerRun, all: readonly LedgerRun[]): Stage[] {
  const out: Stage[] = [];
  const hyp = run.verdict != null && PASS.has(run.verdict);
  out.push({ name: 'Hypothesis', state: hyp ? 'passed' : 'failed', why: hyp ? 'The test passed on its own.' : `The test's verdict is ${words(run.verdict)}.` });
  if (!hyp) return [...out, locked('Robustness'), locked('Backtest'), locked('Paper')];
  const robust = run.workspaceQ != null && run.workspaceQ < ALPHA && run.verdict !== 'unstable';
  out.push({
    name: 'Robustness',
    state: robust ? 'passed' : 'failed',
    why:
      run.workspaceQ == null
        ? 'No workspace-corrected q for this run.'
        : robust
          ? `Survives correction for every test in the workspace (q ${fmtQ(run.workspaceQ)}).`
          : `Does not survive correction for every test in the workspace (q ${fmtQ(run.workspaceQ)}).`,
  });
  if (!robust) return [...out, locked('Backtest'), locked('Paper')];
  const bt = all.find((r) => r.studyId === 'signal_backtest');
  const btPass = bt?.verdict != null && PASS.has(bt.verdict);
  out.push({
    name: 'Backtest',
    state: btPass ? 'passed' : 'failed',
    why: !bt ? 'No backtest has run in this workspace yet.' : btPass ? 'The walk-forward backtest passed after costs.' : `The backtest's verdict is ${words(bt.verdict)}.`,
  });
  out.push(btPass ? { name: 'Paper', state: 'next', why: 'Writing up a passing result is the next step; it is not built yet.' } : locked('Paper'));
  return out;
}

const locked = (name: Stage['name']): Stage => ({ name, state: 'locked', why: 'Opens when the stage before it passes.' });
const words = (v: string | null | undefined) => (v ? v.replace(/_/g, ' ') : 'not recorded');
export const fmtQ = (q: number) => (q < 0.001 ? '< 0.001' : q.toFixed(3));

const HIDDEN = new Set(['historicalCost', 'costProvenance', 'executionCost', 'holdings', 'seriesMetadata', 'label', 'methodName', 'dataHash', 'parameterHash', 'codeVersion', 'workspaceId', 'workspaceTestCount', 'workspaceQ', 'reproducibilityKey']);

const PARAM_WORDS: Record<string, string> = {
  y: 'outcome',
  x: 'driver',
  asset: 'asset',
  pool: 'pool',
  estimator: 'estimator',
  hacLags: 'lags',
  regime: 'regime',
  terms: 'terms',
  window: 'window',
  rollingWindow: 'rolling window',
  train_size: 'training weekends',
  trainSize: 'training rows',
  driver: 'driver',
  notionalUsd: 'trade size',
};

/** The run's parameters in short words; instrument ids become names where the catalogue knows them. */
export function paramWords(params: Record<string, unknown>, nameOf: (id: string) => string): string {
  return Object.entries(params)
    .filter(([k]) => !HIDDEN.has(k))
    .map(([k, v]) => {
      const label = PARAM_WORDS[k] ?? k;
      if (Array.isArray(v)) return `${label} ${v.map((t) => (t && typeof t === 'object' && 'label' in t ? String((t as { label: unknown }).label) : String(t))).join(', ')}`;
      if (k === 'pool' && typeof v === 'string') return `pool ${v.slice(0, 4)}…${v.slice(-4)}`;
      if (k === 'notionalUsd' && typeof v === 'number') return `trade size $${v.toLocaleString('en-US')}`;
      if (typeof v === 'string') return `${label} ${nameOf(v)}`;
      return `${label} ${String(v)}`;
    })
    .join(' · ');
}

export type RerunCheck = { status: 'idle' } | { status: 'running' } | { status: 'match'; compared: number } | { status: 'differ'; diffs: string[] } | { status: 'error'; error: string };

/** Compares the archived result's statistics and verdict with the ones on screen. */
export function compareResults(shown: StudyResult, archived: StudyResult): RerunCheck {
  const diffs: string[] = [];
  if ((shown.verdict ?? null) !== (archived.verdict ?? null)) diffs.push(`verdict ${shown.verdict ?? '—'} vs ${archived.verdict ?? '—'}`);
  const same = (a: number | null | undefined, b: number | null | undefined) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)));
  let compared = 0;
  for (const s of shown.stats) {
    const t = archived.stats.find((x) => x.name === s.name);
    if (!t) {
      diffs.push(`${s.name} missing from the archived run`);
      continue;
    }
    compared++;
    if (!same(s.value, t.value)) diffs.push(`${s.name}: ${s.value} vs ${t.value}`);
    if (!same(s.p, t.p)) diffs.push(`${s.name} p: ${s.p} vs ${t.p}`);
  }
  return diffs.length ? { status: 'differ', diffs } : { status: 'match', compared };
}

/** Compares an archived result's headline with a ledger row (statistic's p and the verdict). */
export function compareWithRun(run: LedgerRun, archived: StudyResult): RerunCheck {
  const diffs: string[] = [];
  if ((run.verdict ?? null) !== (archived.verdict ?? null)) diffs.push(`verdict ${run.verdict ?? '—'} vs ${archived.verdict ?? '—'}`);
  const stat = run.statistic ? archived.stats.find((s) => s.name === run.statistic) : null;
  if (run.statistic && !stat) diffs.push(`${run.statistic} missing from the archived run`);
  if (stat && run.p != null && (stat.p == null || Math.abs(stat.p - run.p) > 1e-12 * Math.max(1, run.p))) diffs.push(`p ${run.p} vs ${stat.p ?? '—'}`);
  return diffs.length ? { status: 'differ', diffs } : { status: 'match', compared: stat ? 1 : 0 };
}

/** The reproducibility key a result carries, when the API recorded it. */
export function keyOf(r: StudyResult | null): string | null {
  const k = r?.params?.reproducibilityKey;
  return typeof k === 'string' && /^[0-9a-f]{64}$/.test(k) ? k : null;
}
