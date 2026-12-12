// The weekend-gap verdict (BL-11, UI-12): the contrast the API's weekend_gap study draws between a strong in-sample
// link (Monday's opening gap moves with the weekend move) and the out-of-sample test that matters (do forecasts beat
// simply holding the pre-open price?). Every number is read from the study's stats and method by name; nothing is
// computed here beyond picking, comparing an interval with zero and wording.
import type { StudyResult, Verdict } from '@contracts';

export interface Figure {
  value: number;
  ci: [number, number] | null;
  p: number | null;
}

export interface WeekendContrast {
  verdict: Verdict | null;
  /** Monday-gap β: how far the opening gap moves per unit of weekend move, in sample. */
  link: Figure | null;
  /** Share of the gap the workbench model explains, when the model fit is given. */
  r2: number | null;
  /** Walk-forward gain over holding the pre-open price (positive = forecasts beat it). */
  gain: Figure | null;
  /** Held-out weekends where the forecast called the direction of the move beyond the pre-open price. */
  hitRate: number | null;
  weekends: number | null;
  heldOut: number | null;
  /** What a firm verdict needs, from the method's own assumption text. */
  needs: { weekends: number; heldOut: number } | null;
  /** 'none': the gain's interval reaches zero or below; 'some': it lies above zero. */
  edge: 'none' | 'some' | null;
  /** Statistic names as the API gives them, for the Prove layer and hovers. */
  names: { link?: string; gain?: string; hit?: string };
}

type LooseStat = { name: string; value: number; ci?: [number, number] | null; p?: number | null };

function find(stats: readonly LooseStat[], re: RegExp): LooseStat | undefined {
  return stats.find((s) => re.test(s.name));
}
const fig = (s: LooseStat | undefined): Figure | null =>
  s && Number.isFinite(s.value) ? { value: s.value, ci: Array.isArray(s.ci) && s.ci.length === 2 ? [s.ci[0], s.ci[1]] : null, p: typeof s.p === 'number' ? s.p : null } : null;

export function weekendContrast(gap: StudyResult | null | undefined, fit?: StudyResult | null): WeekendContrast | null {
  if (!gap || gap.studyId !== 'weekend_gap') return null;
  const stats = gap.stats as LooseStat[];
  const link = find(stats, /monday-gap beta/i);
  const gain = find(stats, /gain over pre-open/i);
  const hit = find(stats, /direction hit rate/i);
  const count = (re: RegExp) => {
    const v = find(stats, re)?.value;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  const rule = gap.method.assumptions.map((a) => a.detail).join(' ').match(/(\d+)\s+complete weekends\s+and\s+(\d+)\s+held-out/i);
  const g = fig(gain);
  const fitR2 = fit && fit.payload.kind === 'model' ? fit.payload.fit.r2 : null;
  return {
    verdict: gap.verdict ?? null,
    link: fig(link),
    r2: typeof fitR2 === 'number' && Number.isFinite(fitR2) ? fitR2 : null,
    gain: g,
    hitRate: hit && Number.isFinite(hit.value) ? hit.value : null,
    weekends: count(/complete weekends/i),
    heldOut: count(/held-out weekends/i),
    needs: rule ? { weekends: Number(rule[1]), heldOut: Number(rule[2]) } : null,
    edge: g?.ci ? (g.ci[0] > 0 ? 'some' : 'none') : g ? (g.value > 0 && (g.p ?? 1) < 0.05 ? 'some' : 'none') : null,
    names: { link: link?.name, gain: gain?.name, hit: hit?.name },
  };
}

/** One sentence for the whole result, chosen by what the two halves say. */
export function weekendHeadline(c: WeekendContrast): string {
  const strongLink = c.link != null && (c.link.p ?? 1) < 0.05;
  if (strongLink && c.edge === 'none') return 'Weekend trading tracks Monday’s open closely, but it does not predict the open any better than the price just before it.';
  if (strongLink && c.edge === 'some') return 'Weekend trading tracks Monday’s open, and its forecasts beat the price just before the open.';
  if (!strongLink && c.edge === 'none') return 'Weekend trading shows no reliable link to Monday’s open, and no forecasting edge.';
  return 'The weekend link is unclear in sample; see the out-of-sample test.';
}
