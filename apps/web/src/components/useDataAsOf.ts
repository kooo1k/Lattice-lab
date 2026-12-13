'use client';

// The data's as-of date: the snapshot's capture day in snapshot mode, otherwise today (UTC). Studies whose range
// ends here ask the same question on every visit that day, so the ledger groups their re-runs.
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

const DAY = 86_400_000;
let pending: Promise<number> | null = null;

/** Exclusive end of the data: midnight UTC after the last daily close the data holds. */
function load(): Promise<number> {
  if (!pending)
    pending = api
      .health()
      .then((h) => {
        const snap = h.snapshotAt ? Date.parse(h.snapshotAt) : NaN;
        return Number.isFinite(snap) ? Math.floor(snap / DAY) * DAY + DAY : Math.floor(Date.now() / DAY) * DAY;
      })
      .catch(() => {
        pending = null;
        return Math.floor(Date.now() / DAY) * DAY;
      });
  return pending;
}

/** Milliseconds of the exclusive end of the data (null until known). The last daily close is the day before. */
export function useDataAsOf(): number | null {
  const [v, setV] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void load().then((t) => live && setV(t));
    return () => {
      live = false;
    };
  }, []);
  return v;
}
