import type { RecordingIndex } from './recordings';

export const NEEDS_ENGINE = 'Needs the live engine';
export const ENGINE_OFFLINE = 'This needs the live engine, which is offline right now.';
export const LIVE = { kind: 'live' } as const;
export type EngineMode = typeof LIVE | { kind: 'offline'; index: RecordingIndex | null; interrupted: boolean };

let mode: EngineMode = LIVE;
const listeners = new Set<() => void>();

export const currentEngineMode = () => mode;
export const serverEngineMode = (): EngineMode => LIVE;
export function subscribeToEngineMode(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setEngineMode(next: EngineMode) {
  if (mode.kind === next.kind) return;
  mode = next.kind === 'live' ? { kind: 'live' } : next;
  listeners.forEach((listener) => listener());
}

export function cachePerEngine<T>(create: () => T): () => T {
  const cache = new WeakMap<EngineMode, { value: T }>();
  return () => {
    const source = currentEngineMode();
    let entry = cache.get(source);
    if (!entry) {
      entry = { value: create() };
      cache.set(source, entry);
    }
    return entry.value;
  };
}
