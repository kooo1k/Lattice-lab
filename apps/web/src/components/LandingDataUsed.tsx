'use client';

// Landing page "Data used": the CoinGecko endpoints the API has called since it started, from its call log, grouped by
// what they supply. Placeholders hold the layout while the log loads; nothing is listed that the log does not hold.
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { ENDPOINT_GROUPS, groupCoinGecko, type GroupedEndpoint, type EndpointGroupKey } from '@/lib/landingSources';
import { endpointRows } from '@/lib/sources';

type Load = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; groups: Record<EndpointGroupKey, GroupedEndpoint[]> };

export function LandingDataUsed() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    api
      .allSourceCalls()
      .then((calls) => live && setLoad({ status: 'ok', groups: groupCoinGecko(endpointRows(calls)) }))
      .catch((e: unknown) => live && setLoad({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, []);

  return (
    <section className="lp-sec" aria-labelledby="lp-data">
      <div className="lp-sec-head">
        <h2 id="lp-data">Data used</h2>
        <p>
          CoinGecko API endpoints the API has called since it started, from its call log, with the number of calls. <Link href="/sources">Sources</Link> lists
          every source, endpoint, failure and cleaning step.
        </p>
      </div>
      {load.status === 'error' ? (
        <p className="dim small">The call log did not load: {load.error}</p>
      ) : (
        <div className="lp-groups" aria-busy={load.status === 'loading'}>
          {ENDPOINT_GROUPS.map((g) => (
            <div key={g.key} className="lp-group">
              <h3>{g.title}</h3>
              {load.status === 'loading' ? (
                <div className="ph-lines" aria-hidden="true">
                  <span className="ph" />
                  <span className="ph" />
                </div>
              ) : load.groups[g.key].length === 0 ? (
                <p className="dim small">None called since the API started.</p>
              ) : (
                <ul>
                  {load.groups[g.key].map((e) => (
                    <li key={e.endpoint}>
                      <code>
                        {e.endpoint.split('/').map((part, k) => (
                          // A line may break only after a slash, so path segments stay whole.
                          <Fragment key={k}>
                            {k > 0 && (
                              <>
                                /<wbr />
                              </>
                            )}
                            {part}
                          </Fragment>
                        ))}
                      </code>
                      <span className="dim">{e.calls === 1 ? '1 call' : `${e.calls} calls`}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
      {load.status === 'loading' && (
        <p className="sr-only" role="status">
          Loading the call log
        </p>
      )}
    </section>
  );
}
