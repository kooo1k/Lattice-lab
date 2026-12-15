'use client';

// The same model fitted on calm weekends only and on stressed weekends only (model_fit's regime filter), for the
// pass-through by regime and the regime row. Each is the API's own fit with its own interval; results are kept for
// the session per request, so switching views does not refit.
import { useEffect, useState } from 'react';
import { api, describeError, type RunRequest } from '@/lib/api';
import { cachePerEngine } from '@/lib/engineMode';
import type { RegimeFit } from './Companions';

type Fits = Record<'calm' | 'stressed', RegimeFit>;
const cacheFor = cachePerEngine(() => new Map<string, Promise<RegimeFit>>());

function fitOnce(req: RunRequest, regime: 'calm' | 'stressed'): Promise<RegimeFit> {
  const cache = cacheFor();
  const r = { ...req, params: { ...req.params, regime } };
  const key = JSON.stringify(r);
  let p = cache.get(key);
  if (!p) {
    p = api
      .runStudy(r)
      .then((result): RegimeFit => ({ status: 'ok', result }))
      .catch((e): RegimeFit => ({ status: 'error', error: describeError(e) }));
    cache.set(key, p);
    // A failure is not kept, so a later visit tries again.
    void p.then((f) => f.status === 'error' && cache.delete(key));
  }
  return p;
}

export function useRegimeFits(req: RunRequest | null): Fits | undefined {
  const key = req ? JSON.stringify(req) : null;
  const [fits, setFits] = useState<Fits | undefined>(undefined);
  useEffect(() => {
    if (!req) {
      setFits(undefined);
      return;
    }
    let alive = true;
    setFits({ calm: { status: 'loading' }, stressed: { status: 'loading' } });
    for (const k of ['calm', 'stressed'] as const)
      void fitOnce(req, k).then((f) => alive && setFits((cur) => (cur ? { ...cur, [k]: f } : cur)));
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return fits;
}
