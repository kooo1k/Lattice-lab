import { describe, expect, it } from 'vitest';
import { failureSummary, stateHint } from './states';

describe('states (UI-05)', () => {
  it('gives a next step for the errors the API client produces', () => {
    expect(stateHint('/studies returned 0 (network): Cannot reach the API at http://localhost:8000')).toMatch(/not answering/);
    expect(stateHint('/studies/run returned 422 (insufficient_data): need 30 points')).toMatch(/longer range/);
    expect(stateHint('/studies/run returned 404 (unknown_study): Unknown study id: x')).toMatch(/does not offer/);
    expect(stateHint('GET /series returned no points for sui')).toMatch(/no data/);
    expect(stateHint('/series returned 400 (invalid_params): bad field')).toMatch(/refused/);
    expect(stateHint('/studies/run returned 500 (internal): boom')).toMatch(/API log/);
    expect(stateHint('/series returned 429 (rate_limited): slow down')).toMatch(/limiting/);
    expect(stateHint('something else')).toBeNull();
  });

  it('summarises failures', () => {
    expect(failureSummary(11, 0)).toBeNull();
    expect(failureSummary(11, 2)).toBe('2 of 11 failed');
    expect(failureSummary(3, 3)).toBe('All 3 failed');
  });
});
