'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Registry } from '@/lib/registry';
import { initialWorkspace } from '@/lib/workspaces';
import {
  parseWorkspace,
  reconcile,
  storageKey,
  workspaceReducer,
  type WorkspaceAction,
  type WorkspaceDoc,
} from '@/lib/workspace';

const SAVE_DELAY_MS = 300;

/**
 * The workspace document for `id`, restored from localStorage once the catalogue is known and autosaved after
 * each change (debounced, flushed on page hide). `storageError` is set when the browser refuses storage.
 */
export function useWorkspace(id: string, name: string, reg: Registry | null) {
  const [doc, setDoc] = useState<WorkspaceDoc | null>(null);
  const [restored, setRestored] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const pending = useRef<WorkspaceDoc | null>(null);
  const key = storageKey(id);

  useEffect(() => {
    if (!reg) return;
    let stored: WorkspaceDoc | null = null;
    try {
      const raw = window.localStorage.getItem(key);
      stored = raw ? parseWorkspace(raw) : null;
    } catch (e) {
      setStorageError(`Could not read saved workspace: ${(e as Error).message}`);
    }
    setRestored(stored != null);
    setDoc(reconcile(stored ?? initialWorkspace(reg, { id, name })));
    // The name only seeds a new document; renaming does not reload it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reg, key, id]);

  const flush = useCallback(() => {
    const d = pending.current;
    if (!d) return;
    pending.current = null;
    try {
      window.localStorage.setItem(key, JSON.stringify(d));
      setStorageError(null);
    } catch (e) {
      setStorageError(`Could not save the workspace: ${(e as Error).message}`);
    }
  }, [key]);

  useEffect(() => {
    if (!doc) return;
    pending.current = doc;
    const t = setTimeout(flush, SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [doc, flush]);

  useEffect(() => {
    const onHide = () => flush();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      flush();
    };
  }, [flush]);

  const dispatch = useCallback((a: WorkspaceAction) => setDoc((d) => (d ? workspaceReducer(d, a) : d)), []);
  const reset = useCallback(() => {
    if (reg) setDoc(initialWorkspace(reg, { id, name }));
    setRestored(false);
  }, [reg, id, name]);

  return { doc, dispatch, reset, restored, storageError };
}
