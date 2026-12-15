import { describe, expect, it } from 'vitest';
import { parseRerunKey, savedStudyPath, summarizeRerun } from './rerun';

const key = 'a1'.repeat(32);
const comparison = {
  dataHashMatches: true,
  codeVersionMatches: true,
  outputs: [{ output: 'stats.Correlation', matches: true }, { output: 'payload.data.rows', matches: true }],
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

  it('reports exact reproduction only when every output and both fingerprints match', () => {
    expect(summarizeRerun(comparison)).toEqual({ status: 'match', compared: 2 });
    expect(summarizeRerun({ ...comparison, dataHashMatches: false })).toEqual({ status: 'differ', diffs: ['Data hash changed.'] });
    expect(summarizeRerun({ ...comparison, codeVersionMatches: false })).toEqual({ status: 'differ', diffs: ['Code version changed.'] });
  });

  it('lists every changed output and fingerprint reported by the engine', () => {
    expect(summarizeRerun({
      dataHashMatches: false,
      codeVersionMatches: false,
      outputs: comparison.outputs.map((output) => ({ ...output, matches: false })),
    })).toEqual({ status: 'differ', diffs: ['Data hash changed.', 'Code version changed.', 'Correlation', 'Result data · Rows'] });
  });

  it('does not claim exact reproduction for missing or incomplete comparisons', () => {
    expect(summarizeRerun(undefined).status).toBe('differ');
    expect(summarizeRerun({ ...comparison, outputs: [] }).status).toBe('differ');
    expect(summarizeRerun({ ...comparison, outputs: [{ output: '', matches: true }] }).status).toBe('differ');
  });
});
