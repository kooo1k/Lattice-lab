import { describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({ api: { runStudy: vi.fn(() => Promise.reject(new Error('Cannot reach the API'))) } }));

import { weekendExample } from './landingExample';
import { weekendContrast } from './weekend';

describe('landing example', () => {
  it('falls back to the recorded API responses, marked as not live, when the API cannot be reached', async () => {
    const ex = await weekendExample(50);
    expect(ex.live).toBe(false);
    expect(ex.model.payload.kind).toBe('model');
    expect(ex.model.payload.kind === 'model' && ex.model.payload.spec.y).toBe('NVDA Monday gap');
    const c = weekendContrast(ex.gap, ex.model)!;
    expect(c.verdict).toBe('conditional');
    expect(c.edge).toBe('none');
    expect(c.link!.p!).toBeLessThan(0.001);
  });
});
