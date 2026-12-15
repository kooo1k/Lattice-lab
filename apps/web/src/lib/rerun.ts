import type { StudyResult } from '@contracts';
import { keyOf } from './ledger';

export function parseRerunKey(value: string | string[] | undefined): string | null {
  return typeof value === 'string' && value.length === 64 && /^[0-9a-f]+$/.test(value) ? value : null;
}

export function savedStudyPath(id: string): string | null {
  return id.length === 38 && /^study_[0-9a-f]+$/.test(id) ? `/study-results/${id}` : null;
}

// Keep the original result across the in-app navigation so the rerun can compare
// it without adding a request or putting result data into the URL.
let original: StudyResult | null = null;

export function rememberRerunOriginal(result: StudyResult) {
  original = result;
}

export function rerunOriginal(key: string): StudyResult | null {
  return keyOf(original) === key ? original : null;
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => equal(item, b[i]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(b)) return false;
  const left = Object.entries(a);
  const right = b as Record<string, unknown>;
  return left.length === Object.keys(right).length && left.every(([key, value]) => Object.hasOwn(right, key) && equal(value, right[key]));
}

const outputLabel = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());

function changedFields(a: Record<string, unknown>, b: Record<string, unknown>) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((field) => !equal(a[field], b[field]));
}

/** Exact comparison of the saved and returned outputs, including intervals, plots and test details. */
export function rerunDifferences(key: string, result: StudyResult, saved: StudyResult | null): string[] {
  const diffs: string[] = [];
  if (keyOf(result) !== key) diffs.push('Reproducibility key');
  if (!saved) return diffs;
  if (saved.studyId !== result.studyId) diffs.push('Study');
  if (!equal(saved.range, result.range)) diffs.push('Sample range');
  if (!equal(saved.verdict, result.verdict)) diffs.push('Verdict');
  if (!equal(saved.refusal, result.refusal)) diffs.push('Study availability');
  if (!equal(saved.method, result.method)) diffs.push('Method and assumptions');
  if (!equal(saved.provenance, result.provenance)) diffs.push('Data provenance');
  for (const name of new Set([...saved.stats, ...result.stats].map((stat) => stat.name))) {
    if (!equal(saved.stats.filter((stat) => stat.name === name), result.stats.filter((stat) => stat.name === name))) diffs.push(name);
  }
  if (saved.payload.kind !== result.payload.kind) diffs.push('Result type');
  else {
    for (const field of changedFields({ ...saved.payload }, { ...result.payload })) {
      if (field === 'data' && saved.payload.kind === 'lens' && result.payload.kind === 'lens') {
        diffs.push(...changedFields(saved.payload.data, result.payload.data).map((key) => `Result data · ${outputLabel(key)}`));
      } else diffs.push(`Result · ${outputLabel(field)}`);
    }
  }
  return diffs;
}
