'use client';

// Landing page "Data used": the API's endpoint catalogue — every CoinGecko endpoint it can use, by purpose, with the
// count it recorded — and a line for the other providers. Placeholders hold the layout while the catalogue loads.
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { api, describeError, type SourceCatalogue } from '@/lib/api';
import { countBasisWords, countWords, splitCatalogue } from '@/lib/landingSources';
import { SOURCE_LABEL, plainError } from '@/lib/provenance';

type Load = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; catalogue: SourceCatalogue };

// The four CoinGecko groups the catalogue holds, as placeholders while it loads.
const PLACEHOLDER_GROUPS = 4;

function EndpointPath({ path }: { path: string }) {
  return (
    <code>
      {path.split('/').map((part, k) => (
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
  );
}

export function LandingDataUsed() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    api
      .sourceCatalogue()
      .then((catalogue) => live && setLoad({ status: 'ok', catalogue }))
      .catch((e: unknown) => live && setLoad({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, []);
  const split = load.status === 'ok' ? splitCatalogue(load.catalogue) : null;
  const basis = load.status === 'ok' ? countBasisWords(load.catalogue) : null;

  return (
    <section className="lp-sec" aria-labelledby="lp-data">
      <div className="lp-sec-head">
        <h2 id="lp-data">Data used</h2>
        <p>
          Every CoinGecko API endpoint the app uses, by what it supplies, with the API&rsquo;s count for each. {basis?.note}{' '}
          <Link href="/sources">Sources</Link> lists every source, endpoint, failure and cleaning step.
        </p>
      </div>
      {load.status === 'error' ? (
        <p className="dim small">The endpoint list did not load: {plainError(load.error)}</p>
      ) : (
        <div className="lp-groups" aria-busy={load.status === 'loading'}>
          {split
            ? split.coingecko.map((g) => (
                <div key={g.group} className="lp-group">
                  <h3>{g.group}</h3>
                  <ul>
                    {g.endpoints.map((e) => (
                      <li key={e.endpoint} title={e.purpose}>
                        <EndpointPath path={e.endpoint} />
                        <span className="dim">{countWords(e.count, load.status === 'ok' ? load.catalogue.countBasis : undefined)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            : Array.from({ length: PLACEHOLDER_GROUPS }, (_, i) => (
                <div key={i} className="lp-group" aria-hidden="true">
                  <div className="ph-lines">
                    <span className="ph" />
                    <span className="ph" />
                    <span className="ph" />
                  </div>
                </div>
              ))}
        </div>
      )}
      {split && split.others.length > 0 && (
        <p className="dim small lp-others">
          Also used:{' '}
          {split.others.map((g, i) => (
            <span key={`${g.source} ${g.group}`}>
              {i ? '; ' : ''}
              {SOURCE_LABEL[g.source as keyof typeof SOURCE_LABEL] ?? g.source} · {g.group} ({g.endpoints.length === 1 ? '1 endpoint' : `${g.endpoints.length} endpoints`},{' '}
              {countWords(
                g.endpoints.reduce((n, e) => n + e.count, 0),
                load.status === 'ok' ? load.catalogue.countBasis : undefined,
              )}
              )
            </span>
          ))}
          .
        </p>
      )}
      {load.status === 'loading' && (
        <p className="sr-only" role="status">
          Loading the endpoint list
        </p>
      )}
    </section>
  );
}
