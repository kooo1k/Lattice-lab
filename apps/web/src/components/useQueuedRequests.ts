'use client';

import { useSyncExternalStore } from 'react';
import { hasQueuedRequests, subscribeToQueue } from '@/lib/requestQueue';

const serverSnapshot = () => false;

export function useQueuedRequests() {
  return useSyncExternalStore(subscribeToQueue, hasQueuedRequests, serverSnapshot);
}
