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
  name: 'Hypothesis' | 'Robustness' | 'Out of sample' | 'Monitored';
  state: StageState;
  why: string;
}

/** Studies that test on observations held out of the fit. */
const OUT_OF_SAMPLE = new Set(['walk_forward', 'weekend_walk_forward', 'weekend_gap', 'signal_backtest']);

/** The outcome or asset a run is about (its asset, else its outcome y), to match held-out tests to it. */
function subjectOf(r: LedgerRun): string | null {
  const v = r.params?.asset ?? r.params?.y;
  return typeof v === 'string' ? v.replace(/_(monday_gap|weekend_move)$/, '') : null;
}

/**
 * The pipeline for one result. Each stage opens only when the one before it passed:
 * Hypothesis — the run's own verdict passes;
 * Robustness — its p still clears 5% after correcting for every test in the workspace, and no break flags instability;
 * Out of sample — a held-out test on the same outcome or asset in the workspace passes (the run itself when it is one);
 * Monitored — the next step after that; the API does not monitor results yet.
 */
export function pipeline(run: LedgerRun, all: readonly LedgerRun[]): Stage[] {
  const out: Stage[] = [];
  const hyp = run.verdict != null && PASS.has(run.verdict);
  out.push({ name: 'Hypothesis', state: hyp ? 'passed' : 'failed', why: hyp ? 'The test passed on its own.' : `The test's verdict is ${words(run.verdict)}.` });
  if (!hyp) return [...out, locked('Robustness'), locked('Out of sample'), locked('Monitored')];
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
  if (!robust) return [...out, locked('Out of sample'), locked('Monitored')];
  const subject = subjectOf(run);
  const held = OUT_OF_SAMPLE.has(run.studyId) ? [run] : all.filter((r) => OUT_OF_SAMPLE.has(r.studyId) && (subject == null || subjectOf(r) === subject));
  const pass = held.find((r) => r.verdict != null && PASS.has(r.verdict));
  out.push({
    name: 'Out of sample',
    state: pass ? 'passed' : 'failed',
    why: !held.length
      ? 'No held-out test on this outcome has run in this workspace yet.'
      : pass
        ? `The held-out test passed (${words(pass.studyId)}).`
        : `The held-out test's verdict is ${words(held[0].verdict)} (${words(held[0].studyId)}).`,
  });
  out.push(pass ? { name: 'Monitored', state: 'next', why: 'Tracking a result after it passes is the next step; the API does not monitor results yet.' } : locked('Monitored'));
  return out;
}

/** The API stores hypotheses with HTML special characters escaped; React escapes on output, so decode them once. */
export function plainHypothesis(text: string | null | undefined): string | null {
  if (!text) return null;
  const t = text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
  return t || null;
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

// ---------- research notebook ----------

/** Parameters that name what a run is about; the rest (window, lags, estimator, range) make variants of it. */
const SUBJECT_KEYS = ['asset', 'y', 'x', 'driver', 'pool', 'series', 'cause', 'effect'] as const;

function subjectParts(r: LedgerRun): string[] {
  const out: string[] = [];
  for (const k of SUBJECT_KEYS) {
    const v = r.params?.[k];
    if (typeof v === 'string' && v) out.push(`${k}=${v}`);
  }
  const terms = r.params?.terms;
  if (Array.isArray(terms))
    out.push(
      `terms=${terms
        .map((t) => (t && typeof t === 'object' ? String((t as { source?: unknown; id?: unknown }).source ?? (t as { id?: unknown }).id ?? '') : String(t)))
        .sort()
        .join('+')}`,
    );
  return out;
}

/**
 * The research question a run belongs to: the API's `question` key when it sends one; until then, the study and
 * the series it is about, so the same question asked with other settings is a variant, not a new row.
 */
export function questionKey(r: LedgerRun): string {
  if (typeof r.question === 'string' && r.question) return `q:${r.question}`;
  return JSON.stringify([r.studyId, ...subjectParts(r)]);
}

export interface Question {
  key: string;
  /** Variants (distinct tests) of the question, newest first; re-runs of one test are already one row from the API. */
  variants: LedgerRun[];
  latest: LedgerRun;
  /** The latest hypothesis note given for any variant, and the first one ever given. */
  note: string | null;
  firstNote: string | null;
}

/** Runs grouped by research question, newest question first (runs arrive newest first). */
export function questions(runs: readonly LedgerRun[]): Question[] {
  const map = new Map<string, LedgerRun[]>();
  for (const r of runs) {
    const k = questionKey(r);
    const list = map.get(k);
    if (list) list.push(r);
    else map.set(k, [r]);
  }
  return [...map.entries()].map(([key, variants]) => {
    const notes = variants.map((v) => plainHypothesis(v.hypothesis)).filter((n): n is string => !!n);
    const firsts = variants.map((v) => plainHypothesis(v.originalHypothesis) ?? plainHypothesis(v.hypothesis)).filter((n): n is string => !!n);
    return { key, variants, latest: variants[0], note: notes[0] ?? null, firstNote: firsts[firsts.length - 1] ?? null };
  });
}

/** The correction in plain words: what the raw p says alone, and what is left after the workspace's tests. */
export function correctionWords(p: number | null, q: number | null, tests: number, alpha = ALPHA): string | null {
  if (p == null) return null;
  const raw = `raw p ${fmtPlain(p)}`;
  const n = `${tests} ${tests === 1 ? 'test' : 'tests'} in this workspace`;
  if (q == null) return `${raw}: ${p < alpha ? 'passes alone' : 'does not pass even alone'}; no workspace q yet`;
  const head = `${raw} → q ${fmtPlain(q)}`;
  if (p >= alpha) return `${head}: does not pass even alone`;
  return q < alpha ? `${head}: passes alone and after ${n}` : `${head}: passes alone, not after ${n}`;
}

const fmtPlain = (v: number) => (v < 0.001 ? '< 0.001' : v.toPrecision(2));
