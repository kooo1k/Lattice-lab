import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StudyDef } from '@contracts';
import { categoryForPlacement, countByCategory, filterCatalogue } from './catalogue';

const defs = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../contracts/fixtures/studies.json', import.meta.url)), 'utf8'),
) as StudyDef[];

describe('catalogue (BL-05)', () => {
  it('counts entries per category', () => {
    const c = countByCategory(defs);
    expect(c.all).toBe(defs.length);
    expect(c.lens).toBe(3);
    expect(c.onchain).toBe(0);
  });
  it('searches question, method, name and id, all words in any order', () => {
    expect(filterCatalogue(defs, 'newey').map((d) => d.id)).toEqual(['rolling_beta']);
    expect(filterCatalogue(defs, 'stressed sensitivity').map((d) => d.id)).toEqual(['regime_scatter']);
    expect(filterCatalogue(defs, 'CORRELATION').map((d) => d.id)).toContain('corr_surface');
    expect(filterCatalogue(defs, 'weekend', 'test')).toEqual([]);
    expect(filterCatalogue(defs, '  ', 'lens')).toHaveLength(3);
  });
  it('maps placements to the category to open on', () => {
    expect(categoryForPlacement('pane')).toBe('time_series');
    expect(categoryForPlacement('lens')).toBe('lens');
  });
});
