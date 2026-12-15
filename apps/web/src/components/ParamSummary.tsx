'use client';

// A run's parameters in two lines: the relationship ("<outcome> ~ <driver(s)>", the outcome alone, or the pool),
// then each setting that differs from the study's defaults as a chip; past `limit` chips, a "+n more" chip lists the
// rest in its tooltip. Chips wrap as whole units. The same layout wherever parameters are shown.
import type { Instrument, StudyDef } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { cachePerEngine } from '@/lib/engineMode';
import { DERIVED_NAMES } from '@/lib/ledger';
import { paramSummary } from '@/lib/params';

interface Catalogue {
  defs: StudyDef[];
  instruments: Instrument[];
  pools: Map<string, string>;
}
const cacheFor = cachePerEngine(() => ({ pending: null as Promise<Catalogue> | null }));
function loadCatalogue(): Promise<Catalogue> {
  const cache = cacheFor();
  if (!cache.pending)
    cache.pending = Promise.all([
      api.studies().catch(() => [] as StudyDef[]),
      api.instruments().catch(() => [] as Instrument[]),
      api
        .weekendAssets()
        .then((r) => r.assets)
        .catch(() => []),
    ]).then(([defs, instruments, assets]) => ({
      defs,
      instruments,
      pools: new Map(assets.flatMap((a) => (a.poolAddress && a.poolLabel ? [[a.poolAddress, a.poolLabel] as [string, string]] : []))),
    }));
  return cache.pending;
}

/** Study defaults, instrument names and pool names, loaded once for every parameter summary on the page. */
export function useParamCatalogue(): Catalogue | null {
  const [c, setC] = useState<Catalogue | null>(null);
  useEffect(() => {
    let live = true;
    void loadCatalogue().then((v) => live && setC(v));
    return () => {
      live = false;
    };
  }, []);
  return c;
}

export function ParamSummary({
  studyId,
  params,
  limit = 4,
  nameOf,
}: {
  studyId: string;
  params: Record<string, unknown> | null | undefined;
  /** Chips shown before "+n more"; Infinity shows them all. */
  limit?: number;
  /** Overrides the catalogue's instrument names (for a page's own labels). */
  nameOf?: (id: string) => string;
}) {
  const cat = useParamCatalogue();
  const s = useMemo(() => {
    const name = nameOf ?? ((id: string) => cat?.instruments.find((i) => i.id === id)?.name ?? DERIVED_NAMES[id] ?? id);
    const def = cat?.defs.find((d) => d.id === studyId);
    const defaults = def ? Object.fromEntries(def.inputs.map((i) => [i.name, i.default])) : undefined;
    return paramSummary(params, { nameOf: name, defaults, poolName: (a) => cat?.pools.get(a) ?? null });
  }, [cat, nameOf, params, studyId]);
  const shown = s.chips.slice(0, limit);
  const rest = s.chips.slice(limit);
  if (!s.relation && !s.chips.length) return <span className="dim">—</span>;
  return (
    <div className="psum">
      {s.relation && <div className="psum-rel" title={s.relation}>{s.relation}</div>}
      {s.chips.length > 0 && (
        <div className="psum-chips">
          {shown.map((c) => (
            <span key={c.key} className="psum-chip">
              <span className="psum-k">{c.label}</span> {c.value}
            </span>
          ))}
          {rest.length > 0 && (
            <span className="psum-chip psum-more" tabIndex={0} title={rest.map((c) => `${c.label} ${c.value}`).join('\n')} aria-label={`${rest.length} more settings: ${rest.map((c) => `${c.label} ${c.value}`).join(', ')}`}>
              +{rest.length} more
            </span>
          )}
        </div>
      )}
    </div>
  );
}
