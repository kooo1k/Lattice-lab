'use client';

// Sources (/sources): each data source the API reports, the upstream endpoints it called with their counts and
// failures, the data mode, and every cleaning step the series report. From GET /health, /sources, /sources/calls and
// the provenance of GET /series; nothing is computed here beyond grouping and counting what the API logged.
import type { Instrument, Series, SourceHealth } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError, type SourceCatalogue } from '@/lib/api';
import type { LoggedCall } from '@/lib/apiCalls';
import { SOURCE_LABEL, plainError } from '@/lib/provenance';
import { WEEKEND_MODEL } from '@/lib/modelFit';
import { watchField } from '@/lib/sidebar';
import { ageWords, cleaningRows, endpointRows, ruleName, sourceRows } from '@/lib/sources';
import { formatClock, formatDay } from '@/lib/time';
import { State } from './State';

type Load<T> = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; value: T };

function useLoad<T>(f: () => Promise<T>, seq: number): Load<T> {
  const [s, setS] = useState<Load<T>>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    setS({ status: 'loading' });
    f()
      .then((value) => alive && setS({ status: 'ok', value }))
      .catch((e: unknown) => alive && setS({ status: 'error', error: describeError(e) }));
    return () => {
      alive = false;
    };
  }, [seq]); // eslint-disable-line react-hooks/exhaustive-deps
  return s;
}

const sourceName = (id: string) => SOURCE_LABEL[id as keyof typeof SOURCE_LABEL] ?? id;
const when = (iso: string | null) => (iso ? `${formatDay(iso, false)} ${formatClock(iso)}` : '—');

/** Every series in the catalogue, in the API's batched requests: daily prices or release levels, plus hourly prices
 * for the tokenized stocks (where single-bar ticks are caught) from their first recorded weekend. */
async function catalogueSeries(insts: Instrument[], hourly: (id: string) => boolean): Promise<{ series: Series[]; failed: string[] }> {
  const groups = new Map<string, { field: ReturnType<typeof watchField>; freq: '1d' | '1h'; ids: string[] }>();
  const add = (field: ReturnType<typeof watchField>, freq: '1d' | '1h', id: string) => {
    const k = `${field}:${freq}`;
    const g = groups.get(k) ?? { field, freq, ids: [] };
    g.ids.push(id);
    groups.set(k, g);
  };
  for (const i of insts) {
    add(watchField(i), '1d', i.id);
    if (i.assetClass === 'tokenized_stock' && hourly(i.id)) add('price', '1h', i.id);
  }
  const series: Series[] = [];
  const failed: string[] = [];
  await Promise.all(
    [...groups.values()].map(async (g) => {
      try {
        series.push(...(await api.series({ ids: g.ids, field: g.field, freq: g.freq, ...(g.freq === '1h' ? { from: WEEKEND_MODEL.from } : {}) })));
      } catch {
        // One failing id fails the batch: ask for each of them alone so the others still report.
        await Promise.all(
          g.ids.map((id) =>
            api
              .series({ ids: [id], field: g.field, freq: g.freq, ...(g.freq === '1h' ? { from: WEEKEND_MODEL.from } : {}) })
              .then((s) => series.push(...s))
              .catch(() => failed.push(`${id} (${g.freq})`)),
          ),
        );
      }
    }),
  );
  return { series, failed };
}

export function SourcesPage() {
  const [seq, setSeq] = useState(0);
  const health = useLoad(() => api.health(), seq);
  const sources = useLoad<SourceHealth[]>(() => api.sources(), seq);
  const catalogue = useLoad(() => api.sourceCatalogue(), seq);
  const calls = useLoad<LoggedCall[]>(() => api.allSourceCalls(), seq);
  const insts = useLoad<Instrument[]>(() => api.instruments(), seq);
  // Hourly history only for the tokenized stocks the API lists as having it; the others show the API's reason.
  const assets = useLoad(() => api.weekendAssets(), seq);
  const [clean, setClean] = useState<Load<{ series: Series[]; failed: string[] }>>({ status: 'loading' });
  useEffect(() => {
    if (insts.status !== 'ok' || assets.status === 'loading') {
      if (insts.status === 'error') setClean({ status: 'error', error: insts.error });
      return;
    }
    const listed = assets.status === 'ok' ? assets.value.assets : [];
    let alive = true;
    setClean({ status: 'loading' });
    catalogueSeries(insts.value, (id) => listed.some((a) => a.asset === id && a.eligible))
      .then((value) => alive && setClean({ status: 'ok', value }))
      .catch((e: unknown) => alive && setClean({ status: 'error', error: describeError(e) }));
    return () => {
      alive = false;
    };
  }, [insts, assets]);
  const noHourly = assets.status === 'ok' ? assets.value.assets.filter((a) => !a.eligible) : [];
  const nameOf = (id: string) => (insts.status === 'ok' ? insts.value.find((i) => i.id === id)?.name : null) ?? id;
  const eps = useMemo(() => (calls.status === 'ok' ? endpointRows(calls.value) : []), [calls]);
  const rows = useMemo(() => (sources.status === 'ok' ? sourceRows(sources.value, eps) : []), [sources, eps]);
  const rules = useMemo(() => (clean.status === 'ok' ? cleaningRows(clean.value.series, nameOf) : []), [clean]); // eslint-disable-line react-hooks/exhaustive-deps
  const h = health.status === 'ok' ? health.value : null;

  return (
    <div className="page sources">
      <header className="page-head">
        <div>
          <h1 className="page-title">Sources</h1>
          <p className="page-sub">Where every number comes from: each source, the endpoints called, their failures, and the cleaning applied to each series.</p>
          <p className="page-sub small">Data by CoinGecko API · FRED</p>
        </div>
        {h && (
          <dl className="src-mode" aria-label="Data mode">
            <div>
              <dt>Data mode</dt>
              <dd>{h.dataMode ?? '—'}</dd>
            </div>
            {h.snapshotAt && (
              <div>
                <dt>Snapshot captured</dt>
                <dd>{when(h.snapshotAt)}</dd>
              </div>
            )}
            <div>
              <dt>API version</dt>
              <dd className="mono">{h.version}</dd>
            </div>
          </dl>
        )}
      </header>

      {sources.status === 'error' && <State kind="error" title="The source status did not load" error={sources.error} action={{ label: 'Retry', onClick: () => setSeq((n) => n + 1) }} />}
      {sources.status === 'loading' && <State kind="loading" title="Reading the source status…" />}
      {sources.status === 'ok' && (
        <section className="card src-card" aria-label="Sources">
          <h2>Data sources</h2>
          <table className="table-v4">
            <thead>
              <tr>
                <th>Source</th>
                <th>Status</th>
                <th>Last fetch</th>
                <th className="n">Freshness</th>
                <th>Feeds</th>
                <th className="n">Endpoints</th>
                <th className="n">Recent calls</th>
                <th className="n">Failures</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.source}>
                  <td>
                    <b>{sourceName(r.source)}</b>
                  </td>
                  <td>{r.status ? <span className={`pill pill-sm ${r.status === 'live' ? 'pill-pos' : r.status === 'down' ? 'pill-neg' : 'pill-warn'}`}>{r.status.replace(/_/g, ' ')}</span> : <span className="dim">not reported</span>}</td>
                  <td className="mono nowrap">{when(r.lastSuccess)}</td>
                  <td className="n mono" title={r.freshnessSeconds != null ? `${Math.round(r.freshnessSeconds)} s since the last successful fetch` : undefined}>
                    {ageWords(r.freshnessSeconds)}
                  </td>
                  <td>{r.feeds.join(' · ') || '—'}</td>
                  <td className="n mono">{calls.status === 'ok' ? r.endpoints : '—'}</td>
                  <td className="n mono">{calls.status === 'ok' ? r.calls : '—'}</td>
                  <td className={`n mono${r.failures ? ' src-fail' : ''}`}>{calls.status === 'ok' ? r.failures : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <EndpointCatalogue load={catalogue} retry={() => setSeq((n) => n + 1)} />

      <section className="card src-card" aria-label="Recent upstream requests">
        <h2>Recent upstream requests</h2>
        {calls.status === 'loading' && <p className="dim">Reading the call log…</p>}
        {calls.status === 'error' && <p className="dim">The call log did not load: <span title={calls.error}>{plainError(calls.error)}</span></p>}
        {calls.status === 'ok' &&
          (eps.length ? (
            <table className="table-v4">
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Endpoint</th>
                  <th>Used for</th>
                  <th className="n">Calls</th>
                  <th className="n">Failures</th>
                  <th>Last call</th>
                </tr>
              </thead>
              <tbody>
                {eps.map((e) => (
                  <tr key={`${e.source} ${e.endpoint}`}>
                    <td>{sourceName(e.source)}</td>
                    <td className="mono src-ep">{e.endpoint}</td>
                    <td className="src-feeds" title={e.feeds.length > 4 ? e.feeds.join(' · ') : undefined}>
                      {e.feeds.slice(0, 4).join(' · ') || '—'}
                      {e.feeds.length > 4 && <span className="dim"> · {e.feeds.length - 4} more</span>}
                    </td>
                    <td className="n mono">
                      {e.calls}
                      {e.replayed && <span className="dim"> · replayed</span>}
                    </td>
                    <td className={`n mono${e.failures ? ' src-fail' : ''}`} title={e.lastFailure ? `last failure: ${e.lastFailure}` : undefined}>
                      {e.failures}
                      {e.lastFailure && <span className="dim"> · {e.lastFailure}</span>}
                    </td>
                    <td className="mono nowrap">{when(e.lastAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="dim">No upstream call is logged yet.</p>
          ))}
      </section>

      <section className="card src-card" aria-label="Cleaning rules applied">
        <h2>Cleaning rules applied</h2>
        <p className="dim small">Each step as the series report it in their provenance, for every series in the catalogue.</p>
        {clean.status === 'loading' && <p className="dim">Reading every series…</p>}
        {clean.status === 'error' && <p className="dim">The series did not load: <span title={clean.error}>{plainError(clean.error)}</span></p>}
        {clean.status === 'ok' && (
          <>
            {rules.length ? (
              rules.map((g) => (
                <div key={g.kind} className="src-rule">
                  <h3>
                    {ruleName(g.kind)} <span className="dim">· {g.rows.length} series · {g.rows.reduce((n, r) => n + (r.count ?? 0), 0)} rows</span>
                  </h3>
                  <table className="table-v4">
                    <thead>
                      <tr>
                        <th>Series</th>
                        <th>Source</th>
                        <th className="n">Rows</th>
                        <th>What it caught</th>
                      </tr>
                    </thead>
                    <tbody>
                      {g.rows.map((r, i) => (
                        <tr key={i}>
                          <td className="nowrap">
                            {r.series} <span className="dim">{r.freq === '1h' ? 'hourly' : r.freq === '1w' ? 'weekly' : 'daily'}</span>
                          </td>
                          <td>{sourceName(r.source)}</td>
                          <td className="n mono">{r.count ?? '—'}</td>
                          <td>{r.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))
            ) : (
              <p className="dim">No series reports a cleaning step.</p>
            )}
            {noHourly.length > 0 && (
              <p className="dim small">
                No hourly series:{' '}
                {noHourly.map((a, i) => (
                  <span key={a.asset}>
                    {i ? '; ' : ''}
                    {a.symbol} ({a.ineligibleReason ?? 'not listed as eligible'})
                  </span>
                ))}
                .
              </p>
            )}
            {clean.value.failed.length > 0 && <p className="dim small">Not loaded: {clean.value.failed.join(', ')}.</p>}
          </>
        )}
      </section>
    </div>
  );
}

const COUNT_LABEL = {
  capture_calls: 'Recorded calls',
  archive_responses: 'Archived responses',
  recent_calls: 'Recent calls',
} satisfies Record<SourceCatalogue['countBasis'], string>;

const COUNT_DETAIL = {
  capture_calls: 'Counts include successful requests saved during the snapshot capture.',
  archive_responses: 'This snapshot stores distinct responses. Each response counts once.',
  recent_calls: 'Counts come from the current API process’s recent request log.',
} satisfies Record<SourceCatalogue['countBasis'], string>;

function EndpointCatalogue({ load, retry }: { load: Load<SourceCatalogue>; retry: () => void }) {
  return (
    <section className="card src-card" aria-label="Endpoint catalogue">
      <h2>Endpoint catalogue</h2>
      {load.status === 'loading' && <State kind="loading" title="Reading endpoints…" compact />}
      {load.status === 'error' && <State kind="error" title="The endpoint catalogue did not load" error={load.error}
        action={{ label: 'Retry', onClick: retry }} compact />}
      {load.status === 'ok' && (
        <>
          <p className="dim small">{COUNT_DETAIL[load.value.countBasis]}
            {load.value.snapshotAt && <> Captured {when(load.value.snapshotAt)}.</>}
          </p>
          <table className="table-v4">
            <thead><tr><th>Endpoint</th><th>Used for</th>
              <th className="n">{COUNT_LABEL[load.value.countBasis]}</th></tr></thead>
            {load.value.groups.map(({ source, group, endpoints }) => (
              <tbody key={`${source}:${group}`}>
                <tr><th colSpan={3} scope="rowgroup">
                  {sourceName(source) === group ? group : `${sourceName(source)} · ${group}`}
                </th></tr>
                {endpoints.map((row) => (
                  <tr key={row.endpoint}>
                    <td className="mono src-ep">{row.endpoint}</td>
                    <td>{row.purpose}</td>
                    <td className="n mono">{row.count}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </>
      )}
    </section>
  );
}
