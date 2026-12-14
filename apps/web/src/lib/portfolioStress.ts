// PF-04 portfolio_stress, read for the wallet card: the connected wallet's holdings replayed through the reference
// asset's worst past spells. Every number is the API's; this module only picks them out.
import type { StudyResult } from '@contracts';

export interface StressWindow {
  from: string;
  to: string;
  days: number;
  referenceFall: number;
  total: number;
  worstDay: number | null;
  maxDrawdown: number | null;
  top: { instrumentId: string; lossUsd: number | null; lossPct: number } | null;
}

export interface WalletStress {
  reference: string;
  /** The covered holdings and their value weights, as the API replayed them. */
  weights: { instrumentId: string; weight: number }[];
  /** The API read the wallet live (params.dataMode), not from the recorded snapshot. */
  live: boolean;
  portfolioUsd: number | null;
  coveredUsd: number | null;
  coverage: number | null;
  excluded: { symbol: string; valueUsd: number | null; reason: string }[];
  windows: StressWindow[];
  /** Mean daily return of the covered holdings on stress days and on other days, and the test that they differ. */
  stressMean: number | null;
  otherMean: number | null;
  test: { name: string; p: number | null } | null;
  finding: string | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function readWalletStress(r: StudyResult | null | undefined): WalletStress | null {
  if (!r || r.payload.kind !== 'lens') return null;
  const d = (r.payload as { data?: Record<string, unknown> }).data;
  if (!d || !Array.isArray(d.windows)) return null;
  const windows: StressWindow[] = [];
  for (const raw of d.windows as Record<string, unknown>[]) {
    const total = num(raw.total);
    const fall = num(raw.referenceFall);
    if (typeof raw.from !== 'string' || typeof raw.to !== 'string' || total == null || fall == null) continue;
    const c = Array.isArray(raw.topContributors) ? (raw.topContributors[0] as Record<string, unknown> | undefined) : undefined;
    const lossPct = num(c?.lossContribution);
    windows.push({
      from: raw.from,
      to: raw.to,
      days: num(raw.days) ?? 0,
      referenceFall: fall,
      total,
      worstDay: num(raw.worstDay),
      maxDrawdown: num(raw.maxDrawdown),
      top: c && typeof c.instrumentId === 'string' && lossPct != null ? { instrumentId: c.instrumentId, lossUsd: num(c.lossContributionUsd), lossPct } : null,
    });
  }
  const stat = (re: RegExp) => r.stats.find((s) => re.test(s.name));
  const test = stat(/lower/i);
  const ids = Array.isArray(d.holdings) ? d.holdings : [];
  const ws = Array.isArray(d.weights) ? d.weights : [];
  const weights = ids.flatMap((id, i) => (typeof id === 'string' && num(ws[i]) != null ? [{ instrumentId: id, weight: ws[i] as number }] : []));
  return {
    reference: typeof d.reference === 'string' ? d.reference : 'btc',
    weights,
    live: r.params.dataMode === 'live',
    portfolioUsd: num(d.portfolioValueUsd),
    coveredUsd: num(d.coveredValueUsd),
    coverage: num(d.pricedCoverage),
    excluded: Array.isArray(d.excludedHoldings)
      ? (d.excludedHoldings as Record<string, unknown>[]).map((e) => ({
          symbol: typeof e.symbol === 'string' ? e.symbol : String(e.instrumentId ?? ''),
          valueUsd: num(e.valueUsd),
          reason: typeof e.reason === 'string' ? e.reason : '',
        }))
      : [],
    windows,
    stressMean: num(stat(/^Stress-day mean/i)?.value),
    otherMean: num(stat(/^Other-day mean/i)?.value),
    test: test ? { name: test.name, p: num(test.p) } : null,
    finding: typeof d.finding === 'string' ? d.finding : null,
  };
}

export interface FactorLoading {
  factor: string;
  loading: number;
  ci: [number, number] | null;
  p: number | null;
  q: number | null;
}

export interface WalletExposure {
  loadings: FactorLoading[];
  rSquared: number | null;
  joint: { p: number | null } | null;
}

/** exposure_xray's portfolio-level loadings, one per requested factor, from the result's stats. */
export function readExposure(r: StudyResult | null | undefined, factors: readonly string[]): WalletExposure | null {
  if (!r) return null;
  const loadings: FactorLoading[] = [];
  for (const f of factors) {
    const s = r.stats.find((x) => x.name === f);
    const v = num(s?.value);
    if (!s || v == null) continue;
    const ci = Array.isArray(s.ci) && s.ci.length === 2 && num(s.ci[0]) != null && num(s.ci[1]) != null ? ([s.ci[0], s.ci[1]] as [number, number]) : null;
    loadings.push({ factor: f, loading: v, ci, p: num(s.p), q: num(s.q) });
  }
  if (!loadings.length) return null;
  const r2 = r.stats.find((x) => /R-squared/i.test(x.name));
  const joint = r.stats.find((x) => /^Joint factor/i.test(x.name));
  return { loadings, rSquared: num(r2?.value), joint: joint ? { p: num(joint.p) } : null };
}
