'use client';

import { Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { currentEngineMode, ENGINE_OFFLINE, serverEngineMode, subscribeToEngineMode } from '@/lib/engineMode';
import { formatDay } from '@/lib/time';

export function useEngineMode() {
  return useSyncExternalStore(subscribeToEngineMode, currentEngineMode, serverEngineMode);
}

export function useEngineOffline() {
  return useEngineMode().kind === 'offline';
}

export function EngineBoundary({ children }: { children: ReactNode }) {
  const mode = useEngineMode();
  return (
    <>
      {mode.kind === 'offline' && (
        <div className="offline-banner" role="status">
          {mode.index ? `Live engine offline — showing results recorded from the ${formatDay(mode.index.snapshotAt)} snapshot.` : 'Live engine offline. No recordings are available.'}
          {mode.interrupted && <span> {ENGINE_OFFLINE}</span>}
        </div>
      )}
      {/* Each source loads the entire page afresh, including the provenance and view state. */}
      <Fragment key={mode.kind}>{children}</Fragment>
    </>
  );
}
