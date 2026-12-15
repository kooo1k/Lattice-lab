'use client';

// On-chain Solana workspace (BL-16): the pool screen from GET /onchain/screen, then pool depth and exit liquidity
// from POST /studies/run. Filters go to the API; the table only sorts and formats what it returns.
import type { Instrument, StudyResult } from '@contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { NEEDS_ENGINE } from '@/lib/engineMode';
import { provenanceTitle } from '@/lib/freshness';
import { DEFAULT_FILTERS, QUOTE_PRESETS, cellTitle, filterError, fmtCell, screenQuery, screenTable, sortRows, type ScreenFilters } from '@/lib/onchainScreen';
import { PoolStudies } from './PoolStudies';
import { useReportProvenance } from './ProvenanceProvider';
import { State } from './State';
import { ProvenanceLine, StatList } from './StudyResultView';
import { useEngineOffline } from './EngineBoundary';

type Load = { status: 'loading' } | { status: 'ok'; result: StudyResult } | { status: 'error'; error: string };

export function OnchainScreen({ studyIds, instruments }: { studyIds: ReadonlySet<string>; instruments: readonly Instrument[] }) {
  const offline = useEngineOffline();
  const [draft, setDraft] = useState<ScreenFilters>(DEFAULT_FILTERS);
  const [applied, setApplied] = useState<ScreenFilters>(DEFAULT_FILTERS);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null);

  useEffect(() => {
    let alive = true;
    setLoad({ status: 'loading' });
    api
      .onchainScreen(screenQuery(applied))
      .then((result) => alive && setLoad({ status: 'ok', result }))
      .catch((e) => alive && setLoad({ status: 'error', error: describeError(e) }));
    return () => {
      alive = false;
    };
  }, [applied, tick]);

  const result = load.status === 'ok' ? load.result : null;
  const table = useMemo(() => (result?.payload.kind === 'lens' ? screenTable(result.payload.data) : null), [result]);
  const rows = useMemo(() => (table && sort ? sortRows(table.rows, sort.col, sort.dir) : (table?.rows ?? [])), [table, sort]);
  const groups = useMemo(() => (result ? [{ usedBy: 'Pool screen', provenance: result.provenance }] : []), [result]);
  useReportProvenance('onchain-screen', groups);

  const error = filterError(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(applied);
  const apply = useCallback(() => {
    if (!filterError(draft)) setApplied(draft);
  }, [draft]);
  const set = <K extends keyof ScreenFilters>(k: K, v: ScreenFilters[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const title = result ? provenanceTitle(result.provenance) : undefined;
  const missing = ['pool_depth', 'exit_liquidity'].filter((id) => !studyIds.has(id));

  return (
    <div className="screen">
      <form
        className="screen-filters"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
        aria-label="Pool screen filters"
      >
        <fieldset className="engine-fields" disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
        <label>
          <span>Min liquidity, USD</span>
          <input name="minLiquidityUsd" className="mono" inputMode="decimal" value={draft.minLiquidityUsd} onChange={(e) => set('minLiquidityUsd', e.target.value)} placeholder="no limit" />
        </label>
        <label>
          <span>Min age, hours</span>
          <input name="minAgeHours" className="mono" inputMode="decimal" value={draft.minAgeHours} onChange={(e) => set('minAgeHours', e.target.value)} placeholder="no limit" />
        </label>
        <label>
          <span>Max top-10 holders, %</span>
          <input name="maxTop10Pct" className="mono" inputMode="decimal" value={draft.maxTop10Pct} onChange={(e) => set('maxTop10Pct', e.target.value)} placeholder="no limit" />
        </label>
        <label>
          <span>Quote token</span>
          <select name="quoteTokenPreset" value={draft.quoteTokenPreset} onChange={(e) => set('quoteTokenPreset', e.target.value)}>
            {QUOTE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="screen-check">
          <input name="excludeHoneypots" type="checkbox" checked={draft.excludeHoneypots} onChange={(e) => set('excludeHoneypots', e.target.checked)} />
          <span>Exclude honeypots</span>
        </label>
        <button type="submit" className="btn-primary" disabled={!!error || (!dirty && load.status !== 'error')}>
          {dirty ? 'Apply screen' : 'Applied'}
        </button>
        {error && (
          <span className="error small" role="alert">
            {error}
          </span>
        )}
        </fieldset>
      </form>

      {load.status === 'loading' && <State compact kind="loading" title="Screening Solana pools…" />}
      {load.status === 'error' && (
        <State compact kind="error" title="The pool screen could not be loaded" error={load.error} action={offline ? undefined : { label: 'Retry', onClick: () => setTick((t) => t + 1) }} />
      )}
      {result && !table && <State compact kind="error" title="The screen did not return a table" error={`The screen answered with a ${result.payload.kind} instead of a table.`} />}
      {result && table && (
        <>
          <div className="screen-summary">
            <StatList stats={result.stats} provenance={result.provenance} />
            {result.method.assumptions.map((a) => (
              <span key={a.name} className="small muted" title={a.detail}>
                <span className={a.ok ? 'ok' : 'warn'}>{a.ok ? '✓' : '!'}</span> {a.name}
              </span>
            ))}
          </div>
          {rows.length === 0 ? (
            <State compact kind="empty" title="No pool passes this screen">
              Loosen a filter, for example a lower minimum liquidity, and apply again.
            </State>
          ) : (
            <div className="screen-table-wrap">
              <table className="screen-table mono" aria-label={result.payload.kind === 'lens' ? result.payload.title : 'Pool screen'}>
                <thead>
                  <tr>
                    {table.columns.map((c, i) => {
                      const on = sort?.col === i;
                      return (
                        <th key={c.name} scope="col" className={c.numeric ? 'right' : ''} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                          <button
                            type="button"
                            onClick={() => setSort(on && sort.dir === 'desc' ? { col: i, dir: 'asc' } : { col: i, dir: c.numeric ? 'desc' : 'asc' })}
                          >
                            {c.name}
                            <span aria-hidden="true">{on ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</span>
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, k) => (
                    <tr key={k}>
                      {r.map((v, i) => (
                        <td key={i} className={table.columns[i].numeric ? 'right' : 'sans'} title={`${cellTitle(v, table.columns[i].name)}\n${title}`}>
                          {fmtCell(v, table.columns[i].kind)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ProvenanceLine provenance={result.provenance} />
        </>
      )}
      {missing.length === 0 || studyIds.size === 0 ? (
        <PoolStudies instruments={instruments} />
      ) : (
        <p className="small dim screen-next">Pool depth and exit liquidity are not in this API&rsquo;s catalogue.</p>
      )}
    </div>
  );
}
