import type { Stat, Verdict } from '@contracts';

const MINUS = '−';

/** Number with a true minus sign and a sensible number of digits. */
export function fmtNum(v: number | null | undefined, digits?: number): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  const d = digits ?? (abs >= 1000 ? 0 : abs >= 100 ? 1 : abs >= 1 ? 2 : 3);
  const s = abs.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  return v < 0 ? MINUS + s : s;
}

/** A statistic's value: whole numbers (counts such as "pools passing") print without decimals. */
export function fmtStat(v: number | null | undefined): string {
  return v != null && Number.isInteger(v) ? fmtNum(v, 0) : fmtNum(v);
}

/** p or q value: "< 0.001" below a thousandth, otherwise up to three significant digits. */
export function fmtP(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  if (v < 0.001) return '< 0.001';
  return Number(v.toPrecision(2)).toString();
}

export function fmtCi(ci: readonly [number, number] | null | undefined): string | null {
  if (!ci) return null;
  return `[${fmtNum(ci[0])}, ${fmtNum(ci[1])}]`;
}

/** "beta_now −3.29 [−4.40, −1.80] · p 0.0004 · q 0.002" as parts, so the UI can style them. */
export function statParts(s: Stat): { name: string; value: string; ci: string | null; p: string | null; q: string | null } {
  return {
    name: s.name,
    value: fmtStat(s.value),
    ci: fmtCi(s.ci),
    p: s.p != null ? fmtP(s.p) : null,
    q: s.q != null ? fmtP(s.q) : null,
  };
}

export type Tone = 'pos' | 'warn' | 'neg' | 'neutral';

export const VERDICT: Record<Verdict, { label: string; tone: Tone }> = {
  significant: { label: 'Significant', tone: 'pos' },
  passes: { label: 'Passes', tone: 'pos' },
  weak: { label: 'Weak', tone: 'warn' },
  conditional: { label: 'Conditional', tone: 'warn' },
  unstable: { label: 'Unstable', tone: 'warn' },
  not_significant: { label: 'Not significant', tone: 'neutral' },
  fails: { label: 'Fails', tone: 'neg' },
};

export function verdictInfo(v: string | null | undefined): { label: string; tone: Tone } | null {
  if (!v) return null;
  return VERDICT[v as Verdict] ?? { label: v.replace(/_/g, ' '), tone: 'neutral' };
}

/** Abbreviations kept in capitals when a label is put into sentence case. */
const ACRONYMS = new Set(['adf', 'hac', 'ols', 'cusum', 'bh', 'fdr', 'var', 'ci', 'mse', 'btc', 'sol', 'eth', 'usd', 'usdc', 'tips', 'nvda', 'spy', 'pca', 'ar', 'garch', 'id', 'ml']);
const PROPER = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'granger', 'pearson', 'spearman', 'markov', 'huber', 'newey', 'west', 'wald', 'benjamini', 'hochberg', 'solana', 'bitcoin', 'nvidia']);

/**
 * A label built from an id or an API name, in sentence case: underscores become spaces, the first word is
 * capitalised, abbreviations stay in capitals ("ADF residuals"), day and proper names keep theirs ("Monday gap"),
 * and words that already mix cases ("NVDAx") are left alone.
 */
export function labelWords(text: string): string {
  return text
    .replace(/_/g, ' ')
    .split(/(\s+|-)/)
    .map((w, i) => {
      if (!/[a-z]/i.test(w)) return w;
      const lower = w.toLowerCase();
      if (ACRONYMS.has(lower)) return lower.toUpperCase();
      if (/[a-z]/.test(w.slice(1)) && /[A-Z]/.test(w.slice(1))) return w;
      if (/^[A-Z0-9]+$/.test(w) && w.length > 1) return w;
      if (PROPER.has(lower) || i === 0) return lower.charAt(0).toUpperCase() + lower.slice(1);
      return lower;
    })
    .join('');
}
