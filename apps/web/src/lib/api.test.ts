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
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('honours seconds and dates within the 1–15 second Retry-After bounds', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
    const { retryDelayMs } = await import('./api');
    expect(retryDelayMs('5')).toBe(5000);
    expect(retryDelayMs('60')).toBe(15000);
    expect(retryDelayMs('0')).toBe(1000);
    expect(retryDelayMs('Tue, 15 Dec 2026 12:00:09 GMT')).toBe(9000);
    expect(retryDelayMs(null)).toBe(2000);
    expect(retryDelayMs('invalid')).toBe(2000);
  });

  it.each([
    { status: 429, code: 'rate_limited', retries: 4 },
    { status: 503, code: 'study_queue_full', retries: 4 },
    { status: 504, code: 'gateway_timeout', retries: 1 },
    { status: 503, code: 'snapshot_unavailable', retries: 0 },
  ])('makes $retries retries for $status $code', async ({ status, code, retries }) => {
    vi.useFakeTimers();
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.lattice.test');
    const fetch = vi.fn(async () => Response.json({ error: { code } }, {
      status,
      headers: { 'Retry-After': '3' },
    }));
    vi.stubGlobal('fetch', fetch);
    const { api } = await import('./api');
    const { hasQueuedRequests } = await import('./requestQueue');
    const result = expect(api.studies()).rejects.toMatchObject({ status, code });

    for (let attempt = 0; attempt < retries; attempt += 1) {
      await vi.advanceTimersByTimeAsync(2999);
      expect(fetch).toHaveBeenCalledTimes(attempt + 1);
      expect(hasQueuedRequests()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
    }
    await result;
    expect(fetch).toHaveBeenCalledTimes(retries + 1);
    expect(hasQueuedRequests()).toBe(false);
  });

  it('shares two slots across all protected endpoints and dispatches waiting calls in order', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.lattice.test');
    vi.stubGlobal('window', { crypto: globalThis.crypto });
    const started: string[] = [];
    const complete = new Map<string, (res: Response) => void>();
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      const path = new URL(url).pathname;
      started.push(path);
      if (path === '/instruments') return Promise.resolve(Response.json([]));
      return new Promise<Response>((resolve) => complete.set(path, resolve));
    }));
    const { api } = await import('./api');
    const { hasQueuedRequests } = await import('./requestQueue');
    const item = { studyId: 'adf', params: {}, range: { from: '2025-01-01', to: '2025-12-01' } };
    const run = api.runStudy(item);
    const batch = api.runBatch([item]);
    const portfolio = api.portfolio('wallet');
    const rerun = api.rerun('saved', 'weekend');
    expect(started).toEqual(['/studies/run', '/studies/run-batch']);
    expect(hasQueuedRequests()).toBe(true);
    await api.instruments();
    expect(started.at(-1)).toBe('/instruments');

    complete.get('/studies/run-batch')!(Response.json([]));
    await batch;
    expect(started.at(-1)).toBe('/portfolio/wallet');
    expect(complete.has('/studies/rerun')).toBe(false);

    complete.get('/studies/run')!(Response.json({}));
    await run;
    expect(started.at(-1)).toBe('/studies/rerun');
    expect(hasQueuedRequests()).toBe(false);

    complete.get('/portfolio/wallet')!(Response.json({}, { headers: { 'X-Lattice-Data-Mode': 'live' } }));
    complete.get('/studies/rerun')!(Response.json({}));
    await expect(portfolio).resolves.toMatchObject({ live: true });
    await rerun;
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
