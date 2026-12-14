import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findTerms, GLOSSARY } from './glossary';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx$/.test(f) ? [p] : [];
  });
}

describe('glossary', () => {
  it('has an entry, with a plain line and a why line, for every term used in a label', () => {
    const used = new Set<string>();
    for (const file of sources(join(__dirname, '..'))) {
      for (const m of readFileSync(file, 'utf8').matchAll(/<Term\b[^>]*?\bk="([^"]+)"/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(15);
    for (const k of used) {
      const e = (GLOSSARY as Record<string, { what: string; why: string }>)[k];
      expect(e, `glossary entry for "${k}"`).toBeDefined();
      expect(e.what.length).toBeGreaterThan(20);
      expect(e.why.length).toBeGreaterThan(20);
    }
  });

  it('covers every required statistical term', () => {
    const required = ['beta', 'se', 'p', 'q', 'hac', 'placebo', 'walkForward', 'baiPerron', 'cusum', 'adf', 'kpss', 'bootstrap', 'sharpe', 'deflatedSharpe', 'drawdown', 'monteCarlo', 'impactBound', 'reserveBound', 'poolFee', 'filtered', 'smoothed', 'expectedDuration', 'cooks', 'huber', 'rerun', 'reproKey'];
    for (const k of required) expect(Object.keys(GLOSSARY)).toContain(k);
  });

  it('finds terms inside labels the API writes, once each and without overlaps', () => {
    const keys = (s: string) => findTerms(s).map((h) => h.key);
    expect(keys('ADF residuals')).toEqual(['adf']);
    expect(keys('Deflated Sharpe')).toEqual(['deflatedSharpe']);
    expect(keys('Annualised Sharpe')).toEqual(['sharpe']);
    expect(keys('CUSUM 0.902, p 0.39, q 0.47')).toEqual(['cusum']);
    expect(keys('Rolling beta with HAC errors')).toEqual(['beta', 'hac']);
    expect(keys('Weekend walk forward')).toEqual(['walkForward']);
    expect(keys('Shuffled timing')).toEqual(['placebo']);
    expect(keys('Bootstrap incremental beta')).toEqual(['bootstrap', 'beta']);
    expect(keys('Monday gap')).toEqual([]);
  });
});
