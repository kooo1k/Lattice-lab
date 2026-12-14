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
  return {
    reference: typeof d.reference === 'string' ? d.reference : 'btc',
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
