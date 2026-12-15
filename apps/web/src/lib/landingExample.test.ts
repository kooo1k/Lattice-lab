import { describe, expect, it } from 'vitest';
import { landingExample, landingSnapshotAt } from './landingExample';
import model from '../../public/recorded/22b4648d682969237e28c80e8f36f4ec97c59b226844f081b9474a818a41a526.json';

describe('recorded landing artifact', () => {
  it('reads the NVDAx verdicts from the three recorded studies', () => {
    expect(landingExample()).toMatchObject({ symbol: 'NVDAx', tracks: 'yes', beats: 'no', survivesCosts: 'no' });
    expect(landingSnapshotAt).toMatch(/^2026-12-14T10:49:38/);
  });

  it('uses the actual Monday opening gaps in their recorded order', () => {
    const { mondayGaps } = landingExample();
    expect(mondayGaps).toHaveLength(75);
    expect(mondayGaps).toEqual(model.payload.series.map(({ y }) => y));
  });
});
