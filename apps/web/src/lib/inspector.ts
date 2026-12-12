// Inspector (UI-03): what to show for a result at each layer. Pure, for tests.
// Glance: the verdict and the one number that matters. Explain: the same in words. Prove: everything needed to
// check it (formula, every stat with its interval, assumptions, inputs, sources, cleaning, Python).
// Nothing here computes a statistic: it reads and words what the API returned.
import type { Provenance, Series, Stat, StudyResult, Verdict } from '@contracts';
import { fmtCi, fmtNum, fmtP } from './format';
import { SOURCE_LABEL } from './provenance';
import { formatDay } from './time';

/** The API may send null where the contract has an optional field. */
type Loose<T> = { [K in keyof T]?: T[K] | null };
export type LooseStat = Pick<Stat, 'name' | 'value'> & Loose<Pick<Stat, 'ci' | 'p' | 'q'>>;

export interface Headline {
  name: string;
  value: number;
  ci: [number, number] | null;
  p: number | null;
  q: number | null;
}

export function toHeadline(s: LooseStat): Headline {
  return { name: s.name, value: s.value, ci: s.ci ?? null, p: s.p ?? null, q: s.q ?? null };
}

/**
 * The one number to lead with: a test's statistic (with its p and q); else the first stat that carries
 * an interval or a p value; else the first stat.
 */
export function headline(r: StudyResult): Headline | null {
  const stats = r.stats as LooseStat[];
  if (r.payload.kind === 'test') {
    const t = r.payload;
    const same = stats.find((s) => s.name === t.statistic.name);
    return { name: t.statistic.name, value: t.statistic.value, ci: same?.ci ?? null, p: t.p ?? same?.p ?? null, q: t.q ?? same?.q ?? null };
  }
  const best = stats.find((s) => s.ci != null) ?? stats.find((s) => s.p != null) ?? stats[0];
  return best ? toHeadline(best) : null;
}

export function question(r: StudyResult): string | null {
  if (r.payload.kind === 'test') return r.payload.question;
  if (r.payload.kind === 'pane' || r.payload.kind === 'lens') return r.payload.title;
  if (r.payload.kind === 'model') return 'What does this model explain, and does it hold up?';
  return null;
}

/** Where zero sits against an interval: the sign is established only when the interval excludes it. */
export function intervalReading(ci: readonly [number, number] | null): 'above' | 'below' | 'spans' | null {
  if (!ci) return null;
  const [lo, hi] = ci[0] <= ci[1] ? ci : [ci[1], ci[0]];
  if (lo > 0) return 'above';
  if (hi < 0) return 'below';
  return 'spans';
}

export const VERDICT_MEANING: Record<Verdict, string> = {
  significant: 'The effect is distinguishable from noise after adjusting for the number of tests run (q value).',
  weak: 'There is some evidence, but not enough to rule out noise once multiple testing is accounted for.',
  not_significant: 'The data do not distinguish this effect from noise over the range tested.',
  unstable: 'The estimate changes across sub-periods, so a single number would mislead.',
  passes: 'The check passes: no evidence of the problem it looks for.',
  fails: 'The check fails: the problem it looks for is present.',
  conditional: 'The effect holds only in some conditions (for example one regime), not across the whole range.',
};

export interface Explanation {
  verdict: string | null;
  measures: string | null;
  number: string[];
  caveats: string[];
  data: string[];
}

export function explain(r: StudyResult, symbol: (id: string) => string = (id) => id): Explanation {
  const h = headline(r);
  const number: string[] = [];
  if (h) {
    number.push(`${h.name} is ${fmtNum(h.value)}.`);
    const reading = intervalReading(h.ci);
    if (h.ci && reading)
      number.push(
        reading === 'spans'
          ? `Its interval ${fmtCi(h.ci)} includes zero, so even the sign is not established.`
          : `Its interval ${fmtCi(h.ci)} lies ${reading === 'above' ? 'above' : 'below'} zero, so the sign is established.`,
      );
    if (h.p != null)
      number.push(
        `p = ${fmtP(h.p)}: how often a result at least this strong would appear by chance if there were no effect.` +
          (h.q != null ? ` q = ${fmtP(h.q)} is the same after adjusting for the other tests run.` : ''),
      );
  }
  const caveats: string[] = [];
  for (const a of r.method.assumptions) if (!a.ok) caveats.push(`Not established: ${a.name}. ${a.detail}`);
  if (r.payload.kind === 'test' && r.payload.note) caveats.push(r.payload.note);
  if (r.payload.kind === 'model' && r.payload.finding) caveats.push(r.payload.finding);
  const data: string[] = [];
  const p = r.params;
  if (p.y != null && p.x != null) data.push(`Y is ${symbol(String(p.y))}, X is ${symbol(String(p.x))}.`);
  data.push(`Computed on ${formatDay(r.range.from)} → ${formatDay(r.range.to)}.`);
  for (const pr of r.provenance) for (const c of pr.cleaning) data.push(c.detail);
  if (r.provenance.some((x) => x.sample)) data.push('This result uses sample data, not a live fetch.');
  return {
    verdict: r.verdict ? VERDICT_MEANING[r.verdict] : null,
    measures: question(r),
    number,
    caveats,
    data,
  };
}

export function sourceName(p: Pick<Provenance, 'source'>): string {
  return p.source === 'coingecko' ? 'Data by CoinGecko API' : (SOURCE_LABEL[p.source] ?? p.source);
}

/** "Copy as Python": the study's snippet, headed with what it was run on, so it can be reproduced. */
export function pythonWithContext(r: StudyResult): string | null {
  if (!r.pythonSnippet) return null;
  const params = Object.entries(r.params)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
  const head = [
    `# Lattice · ${r.method.model} v${r.method.version}`,
    `# params: ${params || 'none'}`,
    `# range: ${r.range.from} → ${r.range.to}`,
    ...r.provenance.map((p) => `# data: ${sourceName(p)} ${p.endpoint} (as of ${p.asOf}${p.sample ? ', sample' : ''})`),
    ...r.provenance.flatMap((p) => p.cleaning.map((c) => `# cleaning: ${c.detail}`)),
  ];
  return `${head.join('\n')}\n${r.pythonSnippet.trimEnd()}\n`;
}

/** For a raw series: the latest value and how many points back it. Nothing is computed. */
export function seriesGlance(s: Series): { last: [string, number] | null; points: number } {
  for (let i = s.points.length - 1; i >= 0; i--) {
    const v = s.points[i][1];
    if (v != null && Number.isFinite(v)) return { last: [s.points[i][0], v], points: s.points.length };
  }
  return { last: null, points: s.points.length };
}
