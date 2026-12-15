import { expect, it } from 'vitest';
import { landingEvidence } from './landingEvidence';

it('summarizes the three recorded NVDAx checks', () => {
  expect(landingEvidence()).toEqual([
    { label: 'Tracks the Monday gap', result: 'yes' },
    { label: 'Beats the pre-open price', result: 'no' },
    { label: 'Survives trading costs', result: 'no' },
  ]);
});
