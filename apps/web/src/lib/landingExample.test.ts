import { describe, expect, it } from 'vitest';
import { landingExample, landingSnapshotAt } from './landingExample';

describe('recorded landing visuals', () => {
  it('uses the same five recording keys as the default study pages', async () => {
    const example = await landingExample();
    expect(example.keys).toMatchObject({
      weekend: '22b4648d682969237e28c80e8f36f4ec97c59b226844f081b9474a818a41a526',
      gap: '4007fa084ebc0864c8004adde64fe725247c14e11287b4c67cd3bd7efecc731c',
      macro: '615e06be337430d54cc0b2fbcff920b891c3d90160da9c873c28efc78fd7070a',
      regime: '78954b93973c0a60f879aeaf0ed7fdcfb92ed1dd7e77fcbdda9bd83d3c68ea95',
      signal: '8b53ca879e2b958187793b15e6f3ccab6e0c14a2735dba907dda521120d6d6ac',
    });
    expect(landingSnapshotAt).toMatch(/^2026-12-14T10:49:38/);
    expect(example.symbol).toBe('NVDAx');
    expect(example.points).toHaveLength(75);
    expect(example.macroRows.map(({ value }) => value)).toEqual(Array(3).fill('Not significant'));
    expect(new Set(example.regimes.map(({ state }) => state))).toEqual(new Set(['calm', 'normal', 'stressed']));
    expect(example.fan.length).toBeGreaterThan(1);
    expect(example.costs.total).toBeGreaterThan(example.costs.fee!);
  });

  it('reports the checks and cost verdicts in the recorded snapshot', async () => {
    const example = await landingExample();
    expect(example.weekendRows.map(({ value }) => value)).toEqual(['yes', 'no', 'no']);
    expect(example.hookRows.map(({ value }) => value)).toEqual(['fails', 'fails', 'warning']);
    expect(example.signalRows.map(({ value }) => value)).toEqual(['No edge', 'No edge', 'Likely']);
  });
});
