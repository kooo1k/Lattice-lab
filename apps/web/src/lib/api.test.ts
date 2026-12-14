import { afterEach, describe, expect, it, vi } from 'vitest';

describe('API address', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('comes from NEXT_PUBLIC_API_URL only, without a trailing slash', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.lattice.test/ ');
    const fetch = vi.fn(async () => new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const { api, API_URL, API_CONFIGURED } = await import('./api');
    expect([API_URL, API_CONFIGURED]).toEqual(['https://api.lattice.test', true]);
    await api.instruments();
    expect(fetch).toHaveBeenCalledWith('https://api.lattice.test/instruments', expect.anything());
  });

  it('fails clearly, without calling anywhere, when no address is set', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', '');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { api, API_CONFIGURED, ApiError } = await import('./api');
    expect(API_CONFIGURED).toBe(false);
    await expect(api.instruments()).rejects.toMatchObject({ status: 0, code: 'not_configured' });
    await expect(api.instruments()).rejects.toBeInstanceOf(ApiError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('busy retries', () => {
  it('waits what Retry-After asks, kept between 1 and 10 seconds, longer on each attempt', async () => {
    const { retryDelayMs } = await import('./api');
    expect(retryDelayMs('5', 0)).toBe(5000);
    expect(retryDelayMs('60', 0)).toBe(10000);
    expect(retryDelayMs(null, 0)).toBe(2000);
    expect(retryDelayMs('2', 2)).toBe(6000);
  });
  it('retries the busy answers only, not a final refusal', async () => {
    const { worthRetrying } = await import('./api');
    expect(worthRetrying(429, null)).toBe(true);
    expect(worthRetrying(503, 'study_queue_full')).toBe(true);
    expect(worthRetrying(503, null)).toBe(true);
    expect(worthRetrying(503, 'wallet_live_unavailable')).toBe(false);
    expect(worthRetrying(503, 'snapshot_unavailable')).toBe(false);
    expect(worthRetrying(404, null)).toBe(false);
  });
});
