import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('announces an interrupted live-only action even when another request triggers the fallback', async () => {
  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.lattice.test');
  vi.stubGlobal('window', { crypto: globalThis.crypto });
  let completeRerun: (response: Response) => void = () => {};
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith('/studies/rerun')) return new Promise<Response>((resolve) => { completeRerun = resolve; });
    if (url === '/recorded/index.json') return Response.json({ snapshotAt: '2026-12-14T10:49:38Z', entries: {} });
    return new Response(null, { status: 502 });
  });
  vi.stubGlobal('fetch', fetch);
  const { api } = await import('./api');
  const { currentEngineMode, ENGINE_OFFLINE } = await import('./engineMode');
  const pending = expect(api.rerun('saved', 'weekend')).rejects.toThrow(ENGINE_OFFLINE);
  await expect(api.instruments()).rejects.toThrow(ENGINE_OFFLINE);
  expect(currentEngineMode()).toMatchObject({ kind: 'offline', interrupted: true });
  completeRerun(Response.json({}));
  await pending;
  await expect(api.portfolio('wallet')).rejects.toThrow(ENGINE_OFFLINE);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://api.lattice.test/studies/rerun', 'https://api.lattice.test/instruments', '/recorded/index.json',
  ]);
});
