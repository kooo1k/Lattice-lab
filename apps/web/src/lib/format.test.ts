import { describe, expect, it } from 'vitest';
import { labelWords } from './format';

describe('labelWords', () => {
  it('puts labels into sentence case, keeping abbreviations and day names', () => {
    expect(labelWords('Adf Residuals')).toBe('ADF residuals');
    expect(labelWords('adf_residuals')).toBe('ADF residuals');
    expect(labelWords('monday_gap')).toBe('Monday gap');
    expect(labelWords('Structural Break Test')).toBe('Structural break test');
    expect(labelWords('Rolling beta with HAC errors')).toBe('Rolling beta with HAC errors');
    expect(labelWords('NVDAx weekend move')).toBe('NVDAx weekend move');
    expect(labelWords('Weekend-gap prediction')).toBe('Weekend-gap prediction');
  });
});
