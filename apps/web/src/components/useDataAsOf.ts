'use client';

import { useEffect, useState } from 'react';
import { dataEnd } from '@/lib/api';
import { dataCutoff } from '@/lib/time';
import { useEngineMode } from './EngineBoundary';

export function useDataEnd(): number | null {
  const mode = useEngineMode();
  const [v, setV] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void dataEnd().then((t) => live && setV(t)).catch(() => { if (live) setV(null); });
    return () => {
      live = false;
    };
  }, [mode]);
  return v;
}

/** Milliseconds of the exclusive UTC end of the data (null until known). */
export function useDataAsOf(): number | null {
  const end = useDataEnd();
  return end == null ? null : dataCutoff(end);
}
