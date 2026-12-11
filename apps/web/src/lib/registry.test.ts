import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StudyDef, StudyResult } from '@contracts';
import { buildRegistry, defaultParams, describePayload, splitResults } from './registry';

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../contracts/fixtures/${name}.json`, import.meta.url)), 'utf8')) as T;

describe('registry (BL-01)', () => {
  const defs = fixture<StudyDef[]>('studies');
  it('indexes the catalogue by id and placement', () => {
    const reg = buildRegistry(defs);
    expect(reg.byId.get('rolling_beta')?.placement).toBe('pane');
    expect(reg.byPlacement.lens.map((d) => d.id)).toContain('corr_surface');
    expect(reg.byPlacement.test.map((d) => d.id)).toEqual(['granger']);
    expect(defaultParams(reg.byId.get('rolling_beta')!)).toEqual({ x: 'us10y_real', y: 'btc', window: '60D' });
  });
  it('splits every fixture result by payload.kind', () => {
    const results = ['rolling_beta', 'regime_shading', 'regime_scatter', 'corr_surface', 'granger', 'weekend_gap'].map((id) =>
      fixture<StudyResult>(`study_${id}`),
    );
    const s = splitResults(results);
    expect(s.panes.map((r) => r.studyId)).toEqual(['rolling_beta']);
    expect(s.overlays.map((r) => r.studyId)).toEqual(['regime_shading']);
    expect(s.lenses).toHaveLength(3);
    expect(s.tests.map((r) => r.studyId)).toEqual(['granger']);
    for (const r of results) expect(describePayload(r)).not.toBe('unknown payload');
  });
});
