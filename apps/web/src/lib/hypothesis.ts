// Hypothesis lab (HL-04, HL-06): the parsed spec as editable chips, the lead-lag profile, the verdict and the
// actions. Pure, for tests. Nothing is computed: the API returns the correlations, band and verdicts.
import type { Freq, HypothesisResult, HypothesisSpec, LensPayload, StudyResult, Verdict } from '@contracts';
import { fmtNum } from './format';
import { pythonWithContext } from './inspector';
import { formatDay } from './time';
import { studyKey, type StudyRef } from './workspace';

export const CAUSE_TRANSFORMS = ['level', 'diff', 'return', 'weekend_return'] as const;
export const EFFECT_TRANSFORMS = ['level', 'diff', 'return', 'monday_gap'] as const;
export const DIRECTIONS = ['same', 'opposite', 'any'] as const;
export const FREQS: readonly Freq[] = ['1h', '1d', '1w'];

export const TRANSFORM_LABEL: Record<string, string> = {
  level: 'level',
  diff: 'change',
  return: 'return',
  weekend_return: 'weekend return',
  monday_gap: 'Monday open gap',
};
export const DIRECTION_LABEL: Record<HypothesisSpec['direction'], string> = { same: 'Same sign', opposite: 'Opposite sign', any: 'Either sign' };
export const FREQ_LABEL: Record<Freq, string> = { '1h': 'hourly', '1d': 'daily', '1w': 'weekly' };
const LAG_UNIT: Record<Freq, [string, string]> = { '1h': ['hour', 'hours'], '1d': ['day', 'days'], '1w': ['week', 'weeks'] };

export type ChipKey = 'cause' | 'effect' | 'direction' | 'sample' | 'alpha';
export interface Chip {
  key: ChipKey;
  label: string;
  value: string;
}

/** "Understood as" chips, in the design's order. */
export function specChips(spec: HypothesisSpec, symbol: (id: string) => string): Chip[] {
  const horizon = spec.effect.horizon ? `, ${spec.effect.horizon}` : '';
  return [
    { key: 'cause', label: 'Cause', value: `${symbol(spec.cause.instrumentId)}, ${TRANSFORM_LABEL[spec.cause.transform] ?? spec.cause.transform}` },
    { key: 'effect', label: 'Effect', value: `${symbol(spec.effect.instrumentId)}, ${TRANSFORM_LABEL[spec.effect.transform] ?? spec.effect.transform}${horizon}` },
    { key: 'direction', label: 'Direction', value: DIRECTION_LABEL[spec.direction] ?? spec.direction },
    { key: 'sample', label: 'Sample', value: `${formatDay(spec.sample.from)} → ${formatDay(spec.sample.to)}, ${FREQ_LABEL[spec.sample.freq] ?? spec.sample.freq}` },
    { key: 'alpha', label: 'Significance', value: `${fmtNum(spec.alpha * 100, 0)}%, FDR-adjusted` },
  ];
}

export function lagUnit(freq: Freq, n = 2): string {
  const [one, many] = LAG_UNIT[freq] ?? ['step', 'steps'];
  return Math.abs(n) === 1 ? one : many;
}

export interface LeadLagBar {
  lag: number;
  corr: number;
  /** Outside the band the API returned (strictly). */
  sig: boolean;
}
export type LeadLagModel = { ok: true; bars: LeadLagBar[]; band: number | null; extent: number } | { ok: false; message: string };

/** Validates the lens payload `{ lags, corr, band }` and marks which bars clear the band. */
export function leadLagModel(p: LensPayload | undefined | null): LeadLagModel {
  if (!p) return { ok: false, message: 'The API returned no lead-lag profile for this hypothesis.' };
  if (p.lens !== 'leadlag') return { ok: false, message: `Expected a lead-lag lens, got "${p.lens}".` };
  const d = p.data as { lags?: unknown; corr?: unknown; band?: unknown };
  if (!Array.isArray(d.lags) || !Array.isArray(d.corr) || d.lags.length !== d.corr.length || d.lags.length === 0)
    return { ok: false, message: 'The lead-lag profile is malformed: lags and correlations do not line up.' };
  const band = typeof d.band === 'number' && Number.isFinite(d.band) && d.band > 0 ? d.band : null;
  const bars: LeadLagBar[] = [];
  for (let i = 0; i < d.lags.length; i++) {
    const lag = Number(d.lags[i]);
    const corr = Number(d.corr[i]);
    if (!Number.isFinite(lag) || !Number.isFinite(corr)) continue;
    bars.push({ lag, corr, sig: band != null && Math.abs(corr) > band });
  }
  if (!bars.length) return { ok: false, message: 'The lead-lag profile has no finite values.' };
  const extent = Math.max(band ?? 0, ...bars.map((b) => Math.abs(b.corr)), 0.1);
  return { ok: true, bars, band, extent };
}

export function lagLabel(lag: number): string {
  return lag > 0 ? `+${lag}` : lag < 0 ? `−${Math.abs(lag)}` : '0';
}

/** Evidence strength from the API's own counts, and whether they match the tests it returned. */
export function evidence(r: Pick<HypothesisResult, 'passed' | 'total' | 'tests'>): { share: number; label: string; mismatch: string | null } {
  const total = Math.max(0, r.total);
  const passed = Math.max(0, Math.min(r.passed, total));
  return {
    share: total ? passed / total : 0,
    label: `${passed} of ${total} tests pass`,
    mismatch: r.tests.length !== total ? `The API reports ${total} tests but returned ${r.tests.length} results; only those are listed.` : null,
  };
}

export const OVERALL_MEANING: Partial<Record<Verdict, string>> = {
  significant: 'The claim holds up: the evidence clears the false-discovery-adjusted threshold across the battery.',
  passes: 'The claim holds up across the battery.',
  weak: 'There is some support, but not enough to rule out noise.',
  not_significant: 'The data do not support the claim over this sample.',
  unstable: 'The link changes over time, so a single verdict would mislead.',
  conditional: 'The link appears only in some conditions, not as a general rule.',
  fails: 'The claim fails the battery.',
};

/** One analysis for "Copy as Python": the spec, then every test's snippet with its context. */
export function hypothesisPython(r: HypothesisResult): string {
  const s = r.spec;
  const head = [
    `# Lattice hypothesis ${r.id}`,
    `# claim: ${s.claim}`,
    `# cause: ${s.cause.instrumentId} ${s.cause.transform} · effect: ${s.effect.instrumentId} ${s.effect.transform}${s.effect.horizon ? ` (${s.effect.horizon})` : ''}`,
    `# direction: ${s.direction} · sample: ${s.sample.from} → ${s.sample.to} ${s.sample.freq} · alpha ${s.alpha}`,
    `# overall: ${r.overall} (${r.passed} of ${r.total} pass)`,
  ].join('\n');
  const parts = r.tests.map((t) => pythonWithContext(t) ?? `# ${t.method.model} v${t.method.version}: no Python snippet returned\n`);
  return [head, ...parts].join('\n\n');
}

/** "Add to workspace as a link": the hypothesis's tests as workspace items, run on the hypothesis's sample. */
export function workspaceRefs(r: HypothesisResult): StudyRef[] {
  const seen = new Set<string>();
  const out: StudyRef[] = [];
  for (const t of r.tests) {
    const placement = placementOf(t);
    if (!placement) continue;
    const params = { ...t.params };
    const key = studyKey(t.studyId, params);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, source: 'study', studyId: t.studyId, placement, params });
  }
  return out;
}

function placementOf(t: StudyResult): StudyRef['placement'] | null {
  switch (t.payload.kind) {
    case 'test':
      return 'test';
    case 'lens':
      return 'lens';
    case 'pane':
      return 'pane';
    case 'overlay':
      return 'overlay';
    default:
      return null;
  }
}

/** Where the spec the API answered for differs from the one sent: the parts a reader would notice. */
export function specDifferences(sent: HypothesisSpec, got: HypothesisSpec): string[] {
  const out: string[] = [];
  if (sent.cause.instrumentId !== got.cause.instrumentId || sent.cause.transform !== got.cause.transform) out.push('cause');
  if (sent.effect.instrumentId !== got.effect.instrumentId || sent.effect.transform !== got.effect.transform) out.push('effect');
  if (sent.direction !== got.direction) out.push('direction');
  if (sent.sample.freq !== got.sample.freq || sent.sample.from.slice(0, 10) !== got.sample.from.slice(0, 10) || sent.sample.to.slice(0, 10) !== got.sample.to.slice(0, 10))
    out.push('sample');
  if (sent.alpha !== got.alpha) out.push('significance');
  return out;
}

/** The lab URL that reruns this claim. */
export function labHref(claim: string): string {
  return `/lab?claim=${encodeURIComponent(claim)}`;
}
