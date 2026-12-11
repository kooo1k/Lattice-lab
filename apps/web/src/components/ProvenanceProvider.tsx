'use client';

import type { Provenance } from '@contracts';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

interface Ctx {
  /** Every Provenance currently on screen. */
  all: Provenance[];
  report: (key: string, provs: Provenance[]) => void;
  clear: (key: string) => void;
}

const ProvenanceCtx = createContext<Ctx | null>(null);

/** Collects the provenance of everything on screen so the shell can show the Sample badge and CoinGecko attribution. */
export function ProvenanceProvider({ children }: { children: ReactNode }) {
  const [byKey, setByKey] = useState<Record<string, Provenance[]>>({});
  const report = useCallback((key: string, provs: Provenance[]) => setByKey((m) => ({ ...m, [key]: provs })), []);
  const clear = useCallback(
    (key: string) =>
      setByKey((m) => {
        if (!(key in m)) return m;
        const next = { ...m };
        delete next[key];
        return next;
      }),
    [],
  );
  const all = useMemo(() => Object.values(byKey).flat(), [byKey]);
  const value = useMemo(() => ({ all, report, clear }), [all, report, clear]);
  return <ProvenanceCtx.Provider value={value}>{children}</ProvenanceCtx.Provider>;
}

export function useProvenance(): Provenance[] {
  return useContext(ProvenanceCtx)?.all ?? [];
}

/** Register provenance under a key while the calling component is mounted. */
export function useReportProvenance(key: string, provs: Provenance[]) {
  const ctx = useContext(ProvenanceCtx);
  const report = ctx?.report;
  const clear = ctx?.clear;
  useEffect(() => {
    report?.(key, provs);
  }, [key, provs, report]);
  useEffect(() => () => clear?.(key), [key, clear]);
}
