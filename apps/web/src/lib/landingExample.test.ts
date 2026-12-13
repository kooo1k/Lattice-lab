import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocked = vi.hoisted(() => ({ configured: true, runStudy: vi.fn() }));
vi.mock('./api', () => ({
  get API_CONFIGURED() {
    return mocked.configured;
  },
  api: {
    runStudy: mocked.runStudy,
    weekendAssets: () => Promise.resolve({ assets: [{ asset: 'nvdax', symbol: 'NVDAx', underlying: 'NVDA', eligible: true }] }),
  },
}));

import { weekendExample } from './landingExample';
import { weekendContrast } from './weekend';
import recorded from '../data/weekend-gap.json';

describe('landing example', () => {
  beforeEach(() => {
    mocked.runStudy.mockReset();
    mocked.runStudy.mockImplementation(() => Promise.reject(new Error('Cannot reach the API')));
  });

  it('falls back to the recorded API responses, marked as not live, when the API cannot be reached', async () => {
    mocked.configured = true;
    const ex = await weekendExample(50);
    expect(mocked.runStudy).toHaveBeenCalledTimes(2);
    expect(ex.live).toBe(false);
    expect(ex.symbol).toBe('NVDAx');
    expect(ex.model.payload.kind === 'model' && ex.model.payload.spec.y).toBe('NVDA Monday gap');
    const c = weekendContrast(ex.gap, ex.model)!;
    // The contrast is the recorded response's own verdict and figures, passed through.
    expect(c.verdict).toBe(recorded.verdict);
    expect(c.edge).toBe('none');
    expect(c.link!.p).toBe(recorded.stats.find((st) => /Monday-gap beta/.test(st.name))!.p);
  });

  it('does not call out at all when no API address is set (a build without one)', async () => {
    mocked.configured = false;
    const ex = await weekendExample(50);
    expect(mocked.runStudy).not.toHaveBeenCalled();
    expect(ex.live).toBe(false);
  });
});
