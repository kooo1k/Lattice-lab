import { describe, expect, it } from 'vitest';
import { REDIRECTS } from './redirects';

describe('redirects', () => {
  it('sends the old Compass page to the Regime map', () => {
    expect(REDIRECTS).toContainEqual({ source: '/app/compass', destination: '/app/regime-map', permanent: true });
  });
});
