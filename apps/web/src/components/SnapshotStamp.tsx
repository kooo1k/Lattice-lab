'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { formatSnapshot } from '@/lib/time';

type Health = Awaited<ReturnType<typeof api.health>>;
let pending: Promise<Health> | undefined;

function useHealth() {
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    let active = true;
    pending ??= api.health();
    pending.then((result) => {
      if (active) setHealth(result);
    }).catch(() => { pending = undefined; });
    return () => { active = false; };
  }, []);
  return health;
}

export function useSnapshotAt() {
  return useHealth()?.snapshotAt ?? null;
}

export function useSnapshotMode() {
  return useHealth()?.dataMode === 'snapshot';
}

export function SnapshotStamp() {
  const snapshotAt = useSnapshotAt();
  return snapshotAt ? <time dateTime={snapshotAt}>{formatSnapshot(snapshotAt)}</time> : null;
}
