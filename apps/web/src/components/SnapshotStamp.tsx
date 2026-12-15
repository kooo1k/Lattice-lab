'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { formatSnapshot } from '@/lib/time';
import { useEngineMode } from './EngineBoundary';

type Health = Awaited<ReturnType<typeof api.health>>;
let pending: { mode: ReturnType<typeof useEngineMode>; request: Promise<Health> } | undefined;

function useHealth() {
  const mode = useEngineMode();
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    let active = true;
    if (mode.kind === 'offline') return;
    if (pending?.mode !== mode) pending = { mode, request: api.health() };
    pending.request.then((result) => {
      if (active) setHealth(result);
    }).catch(() => { if (pending?.mode === mode) pending = undefined; });
    return () => { active = false; };
  }, [mode]);
  return health;
}

export function useSnapshotAt() {
  const mode = useEngineMode();
  const health = useHealth();
  return (mode.kind === 'offline' ? mode.index?.snapshotAt : health?.snapshotAt) ?? null;
}

export function useSnapshotMode() {
  const mode = useEngineMode();
  const health = useHealth();
  return mode.kind === 'offline' || health?.dataMode === 'snapshot';
}

export function SnapshotStamp({ recordedAt }: { recordedAt?: string }) {
  const snapshotAt = useSnapshotAt();
  const at = recordedAt ?? snapshotAt;
  return at ? <time dateTime={at}>{formatSnapshot(at)}</time> : null;
}
