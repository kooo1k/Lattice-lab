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

describe('browser workspaces', () => {
  const first = '550e8400-e29b-41d4-a716-446655440000';
  const second = '550e8400-e29b-41d4-a716-446655440001';
  const storage = new Map<string, string>();
  const ledger = new Map<string, object[]>([[`weekend.${first}`, [{ id: 1 }]]]);
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/ledger') {
      const workspace = parsed.searchParams.get('workspaceId') ?? '';
      return Response.json({ runs: ledger.get(workspace) ?? [] });
    }
    return Response.json({ query: Object.fromEntries(parsed.searchParams), body: JSON.parse(String(init?.body ?? 'null')) });
  });
  const browser = (id: string, blocked = false) => ({
    crypto: { randomUUID: vi.fn(() => id) },
    localStorage: {
      getItem(key: string) {
        if (blocked) throw new Error('Storage unavailable');
        return storage.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        if (blocked) throw new Error('Storage unavailable');
        storage.set(key, value);
      },
    },
  });

  afterEach(() => {
    storage.clear();
    fetch.mockClear();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('keeps the same ledger on reload and separates a second browser', async () => {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.lattice.test');
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('window', browser(first));
    expect((await (await import('./api')).api.ledger('weekend')).runs).toEqual([{ id: 1 }]);
    expect(storage.get('lattice.visitor')).toBe(first);

    vi.resetModules();
    vi.stubGlobal('window', browser(second));
    expect((await (await import('./api')).api.ledger('weekend')).runs).toEqual([{ id: 1 }]);

    vi.resetModules();
    storage.clear();
    expect((await (await import('./api')).api.ledger('weekend')).runs).toEqual([]);
  });

  it('scopes outbound study requests even when storage is blocked', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.lattice.test');
    vi.stubGlobal('fetch', fetch);
    const win = browser(first, true);
    vi.stubGlobal('window', win);
    const { api } = await import('./api');
    const item = { studyId: 'weekend_gap', params: { asset: 'nvdax' }, range: { from: '2025-06-01', to: '2026-12-14' }, workspaceId: 'weekend' };
    await expect(api.runStudy(item)).resolves.toMatchObject({ body: { ...item, workspaceId: `weekend.${first}`, record: false } });
    await expect(api.runBatch([item])).resolves.toMatchObject({ body: { items: [{ workspaceId: `weekend.${first}` }] } });
    await expect(api.runHypothesis({} as Parameters<typeof api.runHypothesis>[0], 'lab')).resolves.toMatchObject({ query: { workspaceId: `lab.${first}` } });
    await expect(api.onchainScreen('')).resolves.toMatchObject({ query: { workspaceId: `onchain.${first}`, record: 'false' } });
    await expect(api.rerun('archived', 'macro')).resolves.toMatchObject({ body: { workspaceId: `macro.${first}`, reproducibilityKey: 'archived' } });
    expect(win.crypto.randomUUID).toHaveBeenCalledTimes(1);
  });
});
