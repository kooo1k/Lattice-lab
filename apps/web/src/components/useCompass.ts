'use client';

// Loads the compass: the edge job per asset against the driver (β) and against BTC (correlation), then the same for
// the trail snapshots; latest prices from /series. Batches stream in so the chart fills as answers arrive. Results
// are kept for the session so returning to the page does not rerun them.
import type { Instrument, Series, StudyResult } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError, type RunRequest } from '@/lib/api';
import { compassUniverse, rangeEnding, TRAIL_OFFSETS } from '@/lib/compass';

const CHUNK = 5;
const PARALLEL = 2;
const cache = new Map<string, StudyResult | { error: string }>();

export type Cell = StudyResult | { error: string } | undefined;

export interface CompassData {
  instruments: Instrument[];
  universe: Instrument[];
  /** Edge job results by `${pairWith}|${offsetDays}|${assetId}`; pairWith is the driver id or "btc". */
  results: Map<string, Cell>;
  prices: Map<string, Series>;
  /** Latest data day used as "now" (end of the ranges). */
  asOf: number | null;
  done: number;
  total: number;
  error: string | null;
}

export const resultKey = (pairWith: string, offset: number, id: string) => `${pairWith}|${offset}|${id}`;

function edgeRequest(x: string, y: string, endMs: number): RunRequest {
  return { studyId: 'pairwise_edges', params: { x, y, series: 'all', window: '30,60,120' }, range: rangeEnding(endMs) };
}

export function useCompass(driver: string, trails: boolean): CompassData {
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [prices, setPrices] = useState<Map<string, Series>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const asOf = useMemo(() => {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    return d.getTime();
  }, []);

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
  const universe = useMemo(() => compassUniverse(instruments), [instruments]);

  // Latest prices: one /series call for every priced asset.
  useEffect(() => {
    if (!universe.length) return;
    let alive = true;
    api
      .series({ ids: universe.map((i) => i.id), field: 'price', freq: '1d', ...rangeEnding(Date.now(), 14) })
      .then((list) => alive && setPrices(new Map(list.map((s) => [s.instrumentId, s]))))
      .catch(() => alive && setPrices(new Map()));
    return () => {
      alive = false;
    };
  }, [universe]);

  useEffect(() => {
    if (!universe.length) return;
    let alive = true;
    const offsets = [0, ...(trails ? TRAIL_OFFSETS : [])];
    const jobs: { key: string; req: RunRequest }[] = [];
    for (const offset of offsets) {
      const end = asOf - offset * 86_400_000;
      for (const inst of universe) jobs.push({ key: resultKey(driver, offset, inst.id), req: edgeRequest(driver, inst.id, end) });
      for (const inst of universe) if (inst.id !== 'btc') jobs.push({ key: resultKey('btc', offset, inst.id), req: edgeRequest('btc', inst.id, end) });
    }
    const todo = jobs.filter((j) => !cache.has(j.key));
    setProgress({ done: jobs.length - todo.length, total: jobs.length });
    const chunks: (typeof todo)[] = [];
    for (let i = 0; i < todo.length; i += CHUNK) chunks.push(todo.slice(i, i + CHUNK));
    let next = 0;
    const worker = async () => {
      while (alive && next < chunks.length) {
        const chunk = chunks[next++];
        try {
          const out = await api.runBatch(chunk.map((c) => c.req));
          chunk.forEach((c, i) => {
            const r = out[i] as StudyResult | { error?: { message?: string } } | undefined;
            cache.set(c.key, r && 'payload' in r ? r : { error: (r as { error?: { message?: string } })?.error?.message ?? 'No answer for this asset.' });
          });
        } catch (e) {
          chunk.forEach((c) => cache.set(c.key, { error: describeError(e) }));
        }
        if (alive) {
          setProgress((p) => ({ ...p, done: p.done + chunk.length }));
          setTick((t) => t + 1);
        }
      }
    };
    void Promise.all(Array.from({ length: PARALLEL }, worker));
    return () => {
      alive = false;
    };
  }, [universe, driver, trails, asOf]);

  // A fresh Map each tick so consumers recompute; entries come from the session cache.
  const results = useMemo(() => {
    void tick;
    return new Map<string, Cell>(cache);
  }, [tick, driver, trails]); // eslint-disable-line react-hooks/exhaustive-deps

  return useMemo(
    () => ({ instruments, universe, results, prices, asOf, done: progress.done, total: progress.total, error }),
    [instruments, universe, results, prices, asOf, progress, error],
  );
}
