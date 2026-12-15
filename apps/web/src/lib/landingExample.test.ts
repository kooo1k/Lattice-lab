import { beforeEach, describe, expect, it, vi } from 'vitest';

const { runStudy, dataEnd } = vi.hoisted(() => ({ runStudy: vi.fn(), dataEnd: vi.fn() }));
vi.mock('./api', () => ({
  dataEnd,
  api: {
    runStudy,
    weekendAssets: () => Promise.resolve({ assets: [{ asset: 'nvdax', symbol: 'NVDAx', underlying: 'NVDA', eligible: true }] }),
  },
}));

import { weekendExample } from './landingExample';
import gap from '../data/weekend-gap.json';
import model from '../data/weekend-model.json';

describe('landing example', () => {
  beforeEach(() => {
    runStudy.mockReset();
    dataEnd.mockResolvedValue(Date.parse('2026-12-14T10:49:38Z'));
  });

  it('uses the active API source for both studies at the data cut', async () => {
    runStudy.mockImplementation(({ studyId }) => Promise.resolve(studyId === 'model_fit' ? model : gap));
    const ex = await weekendExample();
    expect(ex.symbol).toBe('NVDAx');
    expect(ex.gap).toBe(gap);
    expect(ex.model.payload.kind === 'model' && ex.model.payload.spec.y).toBe('NVDA Monday gap');
    expect(runStudy.mock.calls.map(([request]) => request.range.to)).toEqual(['2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z']);
  });

  it('surfaces a missing recording without substituting an older bundled result', async () => {
    runStudy.mockRejectedValue(new Error('This needs the live engine, which is offline right now.'));
    await expect(weekendExample()).rejects.toThrow('This needs the live engine');
  });
});
