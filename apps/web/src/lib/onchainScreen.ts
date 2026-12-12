// On-chain Solana workspace (BL-16): the pool screen from GET /onchain/screen, a StudyResult whose payload is a
// table lens. The browser only filters through the API, sorts and formats; every figure comes from the API.

export interface ScreenFilters {
  minLiquidityUsd: string;
  minAgeHours: string;
  maxTop10Pct: string;
  excludeHoneypots: boolean;
  /** '' for any quote token, or an API preset such as 'rwa_stock'. */
  quoteTokenPreset: string;
}

export const DEFAULT_FILTERS: ScreenFilters = { minLiquidityUsd: '10000', minAgeHours: '', maxTop10Pct: '', excludeHoneypots: true, quoteTokenPreset: '' };

export const QUOTE_PRESETS: readonly { id: string; label: string }[] = [
  { id: '', label: 'Any quote token' },
  { id: 'rwa_stock', label: 'Tokenized stocks' },
];

/** A number field is valid when empty (no limit) or a non-negative number. */
export function filterError(f: ScreenFilters): string | null {
  const bad = (
    [
      ['Minimum liquidity', f.minLiquidityUsd],
      ['Minimum age', f.minAgeHours],
      ['Maximum top-10 share', f.maxTop10Pct],
    ] as const
  ).find(([, v]) => v.trim() !== '' && !(Number.isFinite(Number(v)) && Number(v) >= 0));
  if (bad) return `${bad[0]} must be a number of 0 or more, or empty for no limit.`;
  if (f.maxTop10Pct.trim() !== '' && Number(f.maxTop10Pct) > 100) return 'Maximum top-10 share is a percentage, 0 to 100.';
  return null;
}

/** Query string for GET /onchain/screen; empty fields are left to the API's defaults. */
export function screenQuery(f: ScreenFilters): string {
  const q = new URLSearchParams();
  if (f.minLiquidityUsd.trim()) q.set('minLiquidityUsd', f.minLiquidityUsd.trim());
  if (f.minAgeHours.trim()) q.set('minAgeHours', f.minAgeHours.trim());
  if (f.maxTop10Pct.trim()) q.set('maxTop10Pct', f.maxTop10Pct.trim());
  q.set('excludeHoneypots', String(f.excludeHoneypots));
  if (f.quoteTokenPreset) q.set('quoteTokenPreset', f.quoteTokenPreset);
  return q.toString();
}

export type Cell = string | number | null;
export type ColumnKind = 'usd' | 'pct' | 'hours' | 'score' | 'text';

export interface ScreenTable {
  columns: { name: string; kind: ColumnKind; numeric: boolean }[];
  rows: Cell[][];
}

function kindOf(name: string): ColumnKind {
  if (/\(USD\)|\$/i.test(name)) return 'usd';
  if (/\(%\)|%/.test(name)) return 'pct';
  if (/\(h\)/i.test(name)) return 'hours';
  if (/score/i.test(name)) return 'score';
  return 'text';
}

/** Validates the table lens payload; null when it is not a table. */
export function screenTable(data: unknown): ScreenTable | null {
  if (!data || typeof data !== 'object') return null;
  const { columns, rows } = data as { columns?: unknown; rows?: unknown };
  if (!Array.isArray(columns) || !columns.every((c) => typeof c === 'string') || !Array.isArray(rows)) return null;
  const clean = rows
    .filter((r): r is unknown[] => Array.isArray(r))
    .map((r) => columns.map((_, i) => (typeof r[i] === 'number' && Number.isFinite(r[i]) ? (r[i] as number) : typeof r[i] === 'string' ? (r[i] as string) : null)));
  return {
    columns: (columns as string[]).map((name, i) => {
      const kind = kindOf(name);
      return { name, kind, numeric: kind !== 'text' || clean.some((r) => typeof r[i] === 'number') };
    }),
    rows: clean,
  };
}

/** Sorted copy; missing values always go last, whatever the direction. */
export function sortRows(rows: readonly Cell[][], col: number, dir: 'asc' | 'desc'): Cell[][] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[col];
    const y = b[col];
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * sign;
    return String(x).localeCompare(String(y)) * sign;
  });
}

/** "$3.04M", "$412k", "$940". */
export function fmtUsd(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e12 ? `${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}k` : a.toFixed(0);
  return `${v < 0 ? '−' : ''}$${s}`;
}

/** "6 h", "3 d", "1.4 y" for a pool age in hours. */
export function fmtHours(h: number): string {
  if (h < 48) return `${h < 10 ? h.toFixed(1) : Math.round(h)} h`;
  if (h < 24 * 730) return `${Math.round(h / 24)} d`;
  return `${(h / 24 / 365).toFixed(1)} y`;
}

export function fmtCell(v: Cell, kind: ColumnKind): string {
  if (v == null) return '—';
  if (typeof v === 'string') return v;
  switch (kind) {
    case 'usd':
      return fmtUsd(v);
    case 'pct':
      return `${v.toFixed(v >= 10 ? 0 : 1)}%`;
    case 'hours':
      return fmtHours(v);
    case 'score':
      return v.toFixed(1);
    default:
      return String(v);
  }
}

/** Full value for a cell's hover, so the compact form never hides the number. */
export function cellTitle(v: Cell, column: string): string {
  if (v == null) return `${column}: not reported`;
  return `${column}: ${typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : v}`;
}
