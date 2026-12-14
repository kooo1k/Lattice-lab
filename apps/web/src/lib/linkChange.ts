// GR-04 edge_change, read for the Ledger: has a tested link changed between the latest window and the one before?
// Every number is the API's; this module picks them out and words the status.
import type { StudyResult } from '@contracts';

export type LinkStatus = 'unchanged' | 'new' | 'strengthened' | 'weakened' | 'broken';

export interface WindowEstimate {
  from: string;
  to: string;
  estimate: number;
  ci: [number, number] | null;
  p: number | null;
}

export interface LinkChange {
  metric: 'beta' | 'correlation';
  window: number | null;
  previous: WindowEstimate;
  current: WindowEstimate;
  change: number;
  ci: [number, number] | null;
  p: number | null;
  status: LinkStatus;
  directionReversed: boolean;
  /** The API's one-line finding. */
  finding: string | null;
}

/** Hand-written words for each status the API reports. */
export const LINK_STATUS: Record<LinkStatus, { label: string; tone: 'ns' | 'sig' | 'warn' | 'neg' }> = {
  unchanged: { label: 'no evidence it changed', tone: 'ns' },
  new: { label: 'new in the latest window', tone: 'sig' },
  strengthened: { label: 'stronger than before', tone: 'sig' },
  weakened: { label: 'weaker than before', tone: 'warn' },
  broken: { label: 'held before, not now', tone: 'neg' },
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pair = (v: unknown): [number, number] | null =>
  Array.isArray(v) && v.length === 2 && num(v[0]) != null && num(v[1]) != null ? [v[0] as number, v[1] as number] : null;

function windowOf(v: unknown): WindowEstimate | null {
  if (!v || typeof v !== 'object') return null;
  const w = v as Record<string, unknown>;
  const estimate = num(w.estimate);
  if (estimate == null || typeof w.from !== 'string' || typeof w.to !== 'string') return null;
  return { from: w.from, to: w.to, estimate, ci: pair(w.ci), p: num(w.p) };
}

/** Which measure fits a study: correlation studies compare correlations, the rest compare betas. */
export function linkMetric(studyId: string): 'beta' | 'correlation' {
  return /corr/.test(studyId) ? 'correlation' : 'beta';
}

export function readLinkChange(r: StudyResult | null | undefined): LinkChange | null {
  if (!r || r.payload.kind !== 'lens') return null;
  const data = (r.payload as { data?: Record<string, unknown> }).data;
  const latest = data?.latest as Record<string, unknown> | undefined;
  if (!latest) return null;
  const previous = windowOf(latest.previous);
  const current = windowOf(latest.current);
  const change = num(latest.change);
  const status = latest.status as LinkStatus;
  if (!previous || !current || change == null || !(status in LINK_STATUS)) return null;
  return {
    metric: r.params.metric === 'correlation' ? 'correlation' : 'beta',
    window: num(Number(r.params.window)),
    previous,
    current,
    change,
    ci: pair(latest.ci),
    p: num(latest.p),
    status,
    directionReversed: latest.directionReversed === true,
    finding: typeof data?.finding === 'string' ? data.finding : null,
  };
}

/** The link a ledger run tested: its outcome (y) and driver (x), and whether they are weekly weekend series. */
export interface RunLink {
  x: string;
  y: string;
  weekly: boolean;
}

const WEEKLY = /_(weekend_move|monday_gap)$/;

/**
 * A run tests a link when it names an outcome and a driver: x and y in its parameters, a weekend-gap test of one asset
 * (its weekend move and its Monday gap), or a model fit with a single regressor.
 */
export function runLink(studyId: string, params: Record<string, unknown>): RunLink | null {
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  let x = str(params.x);
  let y = str(params.y);
  if (studyId === 'weekend_gap' && str(params.asset)) {
    x = `${params.asset}_weekend_move`;
    y = `${params.asset}_monday_gap`;
  } else if (studyId === 'model_fit' && y) {
    let terms: unknown = params.terms;
    if (typeof terms === 'string') {
      try {
        terms = JSON.parse(terms);
      } catch {
        terms = null;
      }
    }
    const regs = Array.isArray(terms) ? terms.filter((t) => t && typeof t === 'object' && !('role' in t && t.role !== 'regressor') && !('formula' in t)) : [];
    x = regs.length === 1 ? (str(regs[0].source) ?? str(regs[0].id)) : null;
  }
  if (!x || !y || x === y) return null;
  return { x, y, weekly: WEEKLY.test(x) || WEEKLY.test(y) };
}

/** The window for each of the two compared periods: 60 days, or for weekly links half a year of weekends. */
export const DAILY_WINDOW = 60;
export const WEEKLY_WINDOW = 26;

/**
 * A window that fits two complete periods in the run's sample. Weekly samples count calendar weeks, less a tenth for
 * the weekends a holiday removes; a short sample gets the largest window that still fits twice.
 */
export function linkWindow(link: Pick<RunLink, 'weekly'>, range: { from: string; to: string } | null | undefined): number {
  if (!link.weekly) return DAILY_WINDOW;
  if (!range) return WEEKLY_WINDOW;
  const weeks = Math.floor((Date.parse(range.to) - Date.parse(range.from)) / (7 * 86_400_000));
  if (!Number.isFinite(weeks) || weeks <= 0) return WEEKLY_WINDOW;
  const usable = Math.floor(weeks * 0.9);
  return Math.max(4, Math.min(WEEKLY_WINDOW, Math.floor(usable / 2)));
}
