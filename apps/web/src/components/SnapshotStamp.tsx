'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { formatSnapshot } from '@/lib/time';

let pending: ReturnType<typeof api.health> | undefined;

export function useSnapshotAt() {
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    pending ??= api.health();
    pending.then((health) => {
      if (active && health.snapshotAt) setSnapshotAt(health.snapshotAt);
    }).catch(() => { pending = undefined; });
    return () => { active = false; };
  }, []);
  return snapshotAt;
}

export function SnapshotStamp() {
  const snapshotAt = useSnapshotAt();
  return snapshotAt ? <time dateTime={snapshotAt}>{formatSnapshot(snapshotAt)}</time> : null;
}
