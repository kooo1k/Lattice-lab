import type { StudyResult } from '@contracts';
import { describe, expect, it } from 'vitest';
import { parseRerunKey, rerunDifferences, savedStudyPath } from './rerun';

const key = 'a1'.repeat(32);
const sample: StudyResult = {
  studyId: 'correlation_test',
  params: { reproducibilityKey: key },
  range: { from: '2026-01-01', to: '2026-12-14' },
  verdict: 'not_significant',
  stats: [{ name: 'Correlation', value: 0.2, ci: [-0.1, 0.4] }],
  payload: { kind: 'lens', lens: 'table', title: 'Correlation', data: { rows: [[0.2]] } },
  provenance: [],
  method: { model: 'Test method', version: '1', formula: '', assumptions: [] },
};

describe('saved study and rerun routes', () => {
  it('accepts one canonical key and rejects missing, duplicate or malformed parameters', () => {
    expect(parseRerunKey(key)).toBe(key);
    for (const bad of [undefined, '', [key], [key, key], key.toUpperCase(), key.slice(1), `${key}\n`, 'g'.repeat(64), ` ${key}`]) {
      expect(parseRerunKey(bad)).toBeNull();
    }
  });

  it('links only to API study-share IDs', () => {
    const id = 'study_' + 'a'.repeat(32);
    expect(savedStudyPath(id)).toBe('/study-results/' + id);
    expect(savedStudyPath('../' + id)).toBeNull();
  });

  it('checks the key and compares exact outputs when the saved study is available', () => {
    expect(rerunDifferences(key, structuredClone(sample), sample)).toEqual([]);
    expect(rerunDifferences(key, { ...sample, params: {} }, null)).toEqual(['Reproducibility key']);
    const changed = structuredClone(sample);
    changed.stats[0].ci = [-0.1, 0.5];
    changed.verdict = 'significant';
    if (changed.payload.kind === 'lens') changed.payload.data = { rows: [[0.3]] };
    expect(rerunDifferences(key, changed, sample)).toEqual(['Verdict', 'Correlation', 'Result data · Rows']);
  });
});
