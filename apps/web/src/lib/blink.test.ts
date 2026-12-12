import { describe, expect, it } from 'vitest';
import { actionUrlOf, isLocalAction, pairClaim, parseAction, httpUrl } from './blink';

const BLINK = 'https://dial.to/?action=solana-action%3Ahttps%3A%2F%2Fapi.lattice.test%2Factions%2Fhypothesis%2Fhyp_1';

describe('Blink sharing', () => {
  it('finds the Solana Action inside a Blink link', () => {
    expect(actionUrlOf(BLINK)).toBe('https://api.lattice.test/actions/hypothesis/hyp_1');
    expect(actionUrlOf('https://dial.to/?action=solana-action%3Ahttp%3A%2F%2Flocalhost%3A8000%2Factions%2Fhypothesis%2Fh')).toBe('http://localhost:8000/actions/hypothesis/h');
    expect(actionUrlOf('https://dial.to/')).toBeNull();
    expect(actionUrlOf('not a url')).toBeNull();
    expect(actionUrlOf(undefined)).toBeNull();
    expect(isLocalAction('http://localhost:8000/actions/hypothesis/h')).toBe(true);
    expect(isLocalAction('https://api.lattice.test/actions/hypothesis/h')).toBe(false);
  });

  it('reads what a Blink client shows from the action response', () => {
    const got = parseAction({
      type: 'action',
      title: 'Weekend trading predicts the open',
      description: 'Sample data. Verdict: conditional.',
      icon: 'https://api.lattice.test/actions/icon.svg',
      label: 'Open in Lattice',
      links: { actions: [{ type: 'external-link', label: 'Open in Lattice', href: '/actions/hypothesis/hyp_1' }] },
    });
    expect(got).toEqual({ title: 'Weekend trading predicts the open', description: 'Sample data. Verdict: conditional.', icon: 'https://api.lattice.test/actions/icon.svg', buttons: ['Open in Lattice'] });
    expect(parseAction({ message: 'Lattice result not found' })).toBeNull();
    expect(pairClaim('10-year TIPS yield', 'Bitcoin')).toBe('10-year TIPS yield predicts Bitcoin');
  });
});

describe('httpUrl', () => {
  it('lets only web addresses through as links', () => {
    expect(httpUrl('https://dial.to/?action=solana-action:https://api.lattice.test/actions/study/1')).toMatch(/^https:\/\/dial\.to\//);
    expect(httpUrl('javascript:alert(1)')).toBeNull();
    expect(httpUrl('data:text/html,hi')).toBeNull();
    expect(httpUrl('not a url')).toBeNull();
    expect(httpUrl(null)).toBeNull();
  });
});
