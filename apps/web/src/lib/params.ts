// A run's parameters as people read them everywhere they appear (Ledger, Compare runs, the Lab and the Inspector):
// the relationship in the workstation's form "<outcome> ~ <driver(s)>" (or the outcome alone, or the pool), then
// each other setting as a label and a value, leaving out settings at the study's own defaults. Formatting only.

/** Bookkeeping the API adds to params; never a setting the user chose. */
import { labelWords } from './format';

const HIDDEN = new Set([
  'historicalCost',
  'costProvenance',
  'executionCost',
  'holdings',
  'seriesMetadata',
  'label',
  'methodName',
  'dataHash',
  'parameterHash',
  'codeVersion',
  'workspaceId',
  'workspaceTestCount',
  'workspaceQ',
  'reproducibilityKey',
  'dataMode',
  'snapshotAt',
  'evidenceNote',
  'breakTestUsedForVerdict',
  'walkForward',
  'variantCount',
  // The lab's generated label repeats the relationship line.
  'claim',
]);

/** Keys that make up the relationship line rather than a setting. */
const RELATION = new Set(['y', 'x', 'driver', 'asset', 'pool', 'terms', 'series', 'cause', 'effect', 'btc']);

const LABELS: Record<string, string> = {
  hacLags: 'lags',
  maxlags: 'max lags',
  rollingWindow: 'rolling window',
  train_size: 'training weekends',
  trainSize: 'training rows',
  notionalUsd: 'trade size',
  min_segment: 'min segment',
  n_breaks: 'breaks',
  minLiquidityUsd: 'min liquidity',
  minAgeHours: 'min age',
  maxTop10Pct: 'max top-10 share',
  excludeHoneypots: 'exclude honeypots',
  quoteTokenPreset: 'quote token',
  alpha: 'significance',
};

export interface Chip {
  key: string;
  label: string;
  value: string;
}
export interface ParamSummary {
  /** "<outcome> ~ <drivers>", the outcome alone, or the pool; null when the params name none. */
  relation: string | null;
  chips: Chip[];
}

export interface ParamContext {
  nameOf: (id: string) => string;
  /** The study's own default for each input, from GET /studies. */
  defaults?: Record<string, unknown>;
  /** A pool's display name by address, where the API lists it. */
  poolName?: (address: string) => string | null;
}

const words = (k: string) => LABELS[k] ?? k.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

function num(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(4)));
}

function sameAsDefault(v: unknown, d: unknown): boolean {
  if (d === undefined || d === null) return false;
  if (typeof v === 'number' || typeof d === 'number') return Number(v) === Number(d);
  return String(v) === String(d);
}

function side(v: unknown, nameOf: (id: string) => string): string | null {
  if (typeof v === 'string') return nameOf(v);
  if (v && typeof v === 'object' && typeof (v as { instrumentId?: unknown }).instrumentId === 'string') {
    const o = v as { instrumentId: string; transform?: string };
    return `${nameOf(o.instrumentId)}${o.transform ? `, ${labelWords(o.transform).toLowerCase().replace(/\bmonday\b/, 'Monday')}` : ''}`;
  }
  return null;
}

function termNames(terms: unknown, nameOf: (id: string) => string): string[] {
  if (!Array.isArray(terms)) return [];
  return terms
    .map((t) => {
      if (typeof t === 'string') return nameOf(t);
      if (t && typeof t === 'object') {
        const o = t as { label?: unknown; source?: unknown; id?: unknown };
        if (typeof o.label === 'string') return o.label;
        if (typeof o.source === 'string') return nameOf(o.source);
        if (typeof o.id === 'string') return nameOf(o.id);
      }
      return '';
    })
    .filter(Boolean);
}

function shortAddress(a: string): string {
  return a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

function relationOf(p: Record<string, unknown>, ctx: ParamContext): string | null {
  const { nameOf } = ctx;
  if (typeof p.pool === 'string') return ctx.poolName?.(p.pool) ?? `pool ${shortAddress(p.pool)}`;
  const outcome =
    side(p.effect, nameOf) ??
    (typeof p.y === 'string' ? nameOf(p.y) : null) ??
    (typeof p.asset === 'string' ? (nameOf(`${p.asset}_monday_gap`) !== `${p.asset}_monday_gap` ? nameOf(`${p.asset}_monday_gap`) : nameOf(p.asset)) : null) ??
    (typeof p.series === 'string' ? (p.series === 'all' ? 'Every asset' : p.series.split(',').map(nameOf).join(', ')) : null);
  const drivers = [
    side(p.cause, nameOf),
    typeof p.x === 'string' ? nameOf(p.x) : null,
    typeof p.driver === 'string' ? nameOf(p.driver) : null,
    ...termNames(p.terms, nameOf),
    typeof p.asset === 'string' && nameOf(`${p.asset}_weekend_move`) !== `${p.asset}_weekend_move` && !p.terms ? nameOf(`${p.asset}_weekend_move`) : null,
  ].filter((d): d is string => !!d && d !== outcome);
  if (!outcome) return drivers.length ? drivers.join(' + ') : null;
  return drivers.length ? `${outcome} ~ ${[...new Set(drivers)].join(' + ')}` : outcome;
}

function valueOf(k: string, v: unknown, nameOf: (id: string) => string): string | null {
  if (v == null || v === '') return null;
  if (k === 'notionalUsd' || k === 'minLiquidityUsd') return typeof v === 'number' ? `$${v.toLocaleString('en-US')}` : String(v);
  if (k === 'alpha' && typeof v === 'number') return `${num(v * 100)}%`;
  if (typeof v === 'number') return num(v);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'string') return nameOf(v).replace(/_/g, ' ');
  if (Array.isArray(v)) return v.map((x) => valueOf(k, x, nameOf)).filter(Boolean).join(', ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.from === 'string' && typeof o.to === 'string') return `${o.from.slice(0, 10)} to ${o.to.slice(0, 10)}${typeof o.freq === 'string' ? `, ${o.freq}` : ''}`;
    return null;
  }
  return String(v);
}

export function paramSummary(params: Record<string, unknown> | null | undefined, ctx: ParamContext): ParamSummary {
  const p = params ?? {};
  const chips: Chip[] = [];
  for (const [k, v] of Object.entries(p)) {
    if (HIDDEN.has(k) || RELATION.has(k)) continue;
    if (ctx.defaults && k in ctx.defaults && sameAsDefault(v, ctx.defaults[k])) continue;
    const value = valueOf(k, v, ctx.nameOf);
    if (value) chips.push({ key: k, label: words(k), value });
  }
  return { relation: relationOf(p, ctx), chips };
}

/** One line of text for comparisons and titles. */
export function paramText(s: ParamSummary): string {
  return [s.relation, ...s.chips.map((c) => `${c.label} ${c.value}`)].filter(Boolean).join(' · ');
}
