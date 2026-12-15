import { expect, it } from 'vitest';
import { landingEvidence } from './landingEvidence';

it('uses the full weekend sample, held-out forecasts and fee-plus-impact return', () => {
  const example = landingEvidence();
  expect(example.points).toHaveLength(example.weekends);
  expect(example.weekends).toBe(75);
  expect(example.coefficient.estimate).toBeCloseTo(1.20);
  expect(example.coefficient.ciLow).toBeCloseTo(1.01);
  expect(example.coefficient.ciHigh).toBeCloseTo(1.39);
  expect(example.tracks).toBe(true);
  expect(example.beatsPreOpen).toBe(false);
  expect(example.forecastP).toBeCloseTo(0.84);
  expect(example.heldOut).toBe(67);
  expect(example.survivesCosts).toBe(false);
  expect(example.netReturn).toBeCloseTo(-1.1, 1);
  expect(example.netInterval[0]).toBeCloseTo(-2.9, 1);
  expect(example.netInterval[1]).toBeCloseTo(0.5, 1);
});
