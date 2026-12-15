'use client';

// Loads the regime map: one POST /studies/run for the whole universe, all windows and the trail offsets (the API's
// compass study), plus latest prices from /series. Results are kept for the session per driver.
import type { Instrument, Series, StudyResult } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { useDataAsOf } from './useDataAsOf';
import { api, describeError } from '@/lib/api';
import { cachePerEngine } from '@/lib/engineMode';
import { REGIME_MAP_HISTORY_DAYS, regimeMapAssets, regimeMapTable, regimeMapUniverse, rangeEnding, type RegimeMapCell } from '@/lib/regimeMap';

const cacheFor = cachePerEngine(() => new Map<string, StudyResult>());

export type RegimeMapRun = { status: 'loading' } | { status: 'ok'; result: StudyResult } | { status: 'error'; error: string };

export interface RegimeMapData {
  instruments: Instrument[];
  /** The assets placed: what the study returned, else the eligible instruments while it runs. */
  universe: Instrument[];
  run: RegimeMapRun;
  table: Map<string, RegimeMapCell>;
  prices: Map<string, Series>;
  /** End of the requested range (midnight UTC today). */
  asOf: number | null;
  error: string | null;
}

export function useRegimeMap(driver: string): RegimeMapData {
  const cache = cacheFor();
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [prices, setPrices] = useState<Map<string, Series>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const asOf = useDataAsOf();
  const [run, setRun] = useState<RegimeMapRun>(() => (cache.has(driver) ? { status: 'ok', result: cache.get(driver)! } : { status: 'loading' }));

  useEffect(() => {
    let alive = true;
    api
      .instruments()
      .then((xs) => alive && setInstruments(xs))
      .catch((e) => alive && setError(describeError(e)));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (asOf == null) return;
    const hit = cache.get(driver);
    if (hit) {
      setRun({ status: 'ok', result: hit });
      return;
    }
    let alive = true;
    setRun({ status: 'loading' });
    api
      .runStudy({ studyId: 'compass', params: { driver }, range: rangeEnding(asOf, REGIME_MAP_HISTORY_DAYS), workspaceId: 'regime-map', record: false })
      .then((result) => {
        cache.set(driver, result);
        if (alive) setRun({ status: 'ok', result });
      })
      .catch((e) => alive && setRun({ status: 'error', error: describeError(e) }));
    return () => {
      alive = false;
    };
  }, [driver, asOf, cache]);

  const result = run.status === 'ok' ? run.result : null;
  const table = useMemo(() => regimeMapTable(result), [result]);
  const universe = useMemo(() => {
    const ids = regimeMapAssets(result);
    if (!ids.length) return regimeMapUniverse(instruments);
    const byId = new Map(instruments.map((i) => [i.id, i]));
    return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  }, [result, instruments]);

  // Latest prices: one /series call for every placed asset.
  const priceKey = universe.map((i) => i.id).join(',');
  useEffect(() => {
    if (!priceKey || asOf == null) return;
    let alive = true;
    api
      .series({ ids: priceKey.split(','), field: 'price', freq: '1d', ...rangeEnding(asOf, 14) })
      .then((list) => alive && setPrices(new Map(list.map((s) => [s.instrumentId, s]))))
      .catch(() => alive && setPrices(new Map()));
    return () => {
      alive = false;
    };
  }, [priceKey, asOf]);

  return useMemo(() => ({ instruments, universe, run, table, prices, asOf, error }), [instruments, universe, run, table, prices, asOf, error]);
}
