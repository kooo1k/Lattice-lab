// The weekend-gap study's robustness fields (DA/QE handoff): the break tests by sample, the influential weekends and
// the sensitivity fits. Read by name from payload.data; nothing is estimated here.
import type { StudyResult } from '@contracts';

// Windows-1252 code points 0x80–0x9F, for undoing UTF-8 text that was decoded as Windows-1252 ("â€“" for "–").
const CP1252: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a,
  0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

/** Repairs text whose UTF-8 bytes were read as Windows-1252 (e.g. "Baiâ€“Perron"); other text is returned as is. */
export function fixText(s: string): string {
  if (!/[Â-ô][\u0080-¿Œ-™]/.test(s)) return s;
  const bytes: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x100) bytes.push(c);
    else if (CP1252[c] != null) bytes.push(CP1252[c]);
    else return s;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return s;
  }
}

/** How the study measures the Monday open, in the API's words (the weekend-gap method's "Monday open proxy" note). */
export function mondayOpenNote(r: StudyResult | null | undefined): string | null {
  const a = r?.method?.assumptions?.find((x) => /monday open/i.test(x.name));
  return a?.detail ? fixText(a.detail) : null;
}

export interface BreakTest {
  methodName: string;
  date: string;
  p: number | null;
  /** The API's sample id, e.g. "selected_sample" or "trailing_52_weeks". */
  sample: string;
  n: number | null;
  usedForVerdict: boolean;
}

type Data = Record<string, unknown>;
const dataOf = (r: StudyResult | null | undefined): Data | null => ((r?.payload as { data?: Data } | undefined)?.data ?? null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function breakTests(r: StudyResult | null | undefined): BreakTest[] {
  const raw = dataOf(r)?.breakTests;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((t: Data) =>
    typeof t?.date === 'string'
      ? [{ methodName: fixText(String(t.methodName ?? t.id ?? 'break test')), date: t.date, p: num(t.p), sample: String(t.sample ?? ''), n: num(t.n), usedForVerdict: t.usedForVerdict === true }]
      : [],
  );
}

/** The sample id in words: "trailing_52_weeks" → "trailing 52 weeks"; the selected sample is the full sample. */
export const sampleWords = (s: string) => (s === 'selected_sample' ? 'full sample' : s.replace(/_/g, ' '));

export interface Influence {
  /** Weekends whose removal moves β by more than one standard error (days, YYYY-MM-DD). */
  flagged: string[];
  methodName: string | null;
  primary: { beta: number; n: number | null } | null;
  /** The fit without each flagged weekend, when the API returns it. */
  without: { date: string; beta: number }[];
  robust: { beta: number; methodName: string } | null;
}

const day = (iso: string) => iso.slice(0, 10);

export function influenceOf(r: StudyResult | null | undefined): Influence | null {
  const d = dataOf(r);
  if (!d) return null;
  const diags = Array.isArray(d.diagnostics) ? (d.diagnostics as Data[]) : [];
  const cook = diags.find((x) => x.id === 'cooks_distance');
  const inf = (d.influence ?? null) as Data | null;
  const rawFlagged = Array.isArray(inf?.flaggedDates) ? (inf!.flaggedDates as unknown[]) : Array.isArray(cook?.flaggedDates) ? (cook!.flaggedDates as unknown[]) : [];
  const flagged = rawFlagged.filter((x): x is string => typeof x === 'string').map(day);
  // Named fits (sensitivity.fullFit / withoutFlaggedWeekend / huberFit) when the API sends them, else the list.
  const named = d.sensitivity && typeof d.sensitivity === 'object' && !Array.isArray(d.sensitivity) ? (d.sensitivity as Record<string, Data | null>) : null;
  const fits = named ? (Object.values(named).filter((f): f is Data => !!f && typeof f === 'object')) : Array.isArray(d.sensitivityFits) ? (d.sensitivityFits as Data[]) : [];
  const ols = named?.fullFit ?? fits.find((f) => f.excludedDate == null && !/huber/i.test(String(f.methodName ?? '')));
  const huber = named?.huberFit ?? fits.find((f) => /huber/i.test(String(f.methodName ?? '')));
  const points = Array.isArray((d.influence as Data | undefined)?.points) ? ((d.influence as Data).points as Data[]) : [];
  const without = flagged.flatMap((date) => {
    const f = fits.find((x) => typeof x.excludedDate === 'string' && day(x.excludedDate) === date);
    const b = num(f?.beta) ?? num(points.find((pt) => typeof pt.date === 'string' && day(pt.date) === date)?.betaWithout);
    return b != null ? [{ date, beta: b }] : [];
  });
  return {
    flagged,
    methodName: cook?.methodName ? fixText(String(cook.methodName)) : null,
    primary: num(ols?.beta) != null ? { beta: num(ols!.beta)!, n: num(ols!.n) } : null,
    without,
    robust: huber && num(huber.beta) != null ? { beta: num(huber.beta)!, methodName: fixText(String(huber.methodName)) } : null,
  };
}
