'use client';

import type { Provenance } from '@contracts';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Usage } from '@/lib/apiCalls';
import type { Cadence } from '@/lib/freshness';

interface Ctx {
  /** Every Provenance currently on screen. */
  all: Provenance[];
  /** The same, with what on screen each one is behind (UI-11, TR-01/02). */
  usage: Usage[];
  report: (key: string, usages: Usage[]) => void;
  clear: (key: string) => void;
}

const ProvenanceCtx = createContext<Ctx | null>(null);

/**
 * Collects the provenance of everything on screen so the shell can show the Sample badge, the CoinGecko attribution,
 * the API calls panel and freshness flags.
 */
export function ProvenanceProvider({ children }: { children: ReactNode }) {
  const [byKey, setByKey] = useState<Record<string, Usage[]>>({});
  const report = useCallback((key: string, usages: Usage[]) => setByKey((m) => ({ ...m, [key]: usages })), []);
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
  const usage = useMemo(() => Object.values(byKey).flat(), [byKey]);
  const all = useMemo(() => usage.map((u) => u.provenance), [usage]);
  const value = useMemo(() => ({ all, usage, report, clear }), [all, usage, report, clear]);
  return <ProvenanceCtx.Provider value={value}>{children}</ProvenanceCtx.Provider>;
}

export function useProvenance(): Provenance[] {
  return useContext(ProvenanceCtx)?.all ?? [];
}

export function useProvenanceUsage(): Usage[] {
  return useContext(ProvenanceCtx)?.usage ?? [];
}

/** What on screen a group of provenance is behind. */
export interface UsageGroup {
  usedBy: string;
  provenance: readonly Provenance[];
  cadence?: Cadence;
  /** The API read these live (X-Lattice-Data-Mode: live), not from the recorded snapshot. */
  live?: boolean;
}

/** Register provenance under a key while the calling component is mounted, labelled with what it is behind. */
export function useReportProvenance(key: string, groups: readonly UsageGroup[]) {
  const ctx = useContext(ProvenanceCtx);
  const report = ctx?.report;
  const clear = ctx?.clear;
  useEffect(() => {
    report?.(
      key,
      groups.flatMap((g) => g.provenance.map((provenance) => ({ usedBy: g.usedBy, provenance, cadence: g.cadence, ...(g.live ? { live: true } : {}) }))),
    );
  }, [key, groups, report]);
  useEffect(() => () => clear?.(key), [key, clear]);
}
