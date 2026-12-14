'use client';

// Inspector (UI-03): any result in three layers. Glance: verdict and the number that matters. Explain: the same in
// words, with what is not established. Prove: formula, every stat with its interval, assumptions, inputs, sources,
// cleaning, and "Copy as Python".
import { ReproKey } from './ReproKey';
import type { Series, StudyResult } from '@contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { fmtCi, fmtNum, fmtP } from '@/lib/format';
import { explain, headline, pythonWithContext, question, seriesGlance, sourceName, type LooseStat } from '@/lib/inspector';
import { modelPayload, proveLines } from '@/lib/modelFit';
import { formatClock, formatDay } from '@/lib/time';
import { NumberView } from './NumberView';
import { ParamSummary } from './ParamSummary';
import { State } from './State';
import { AssumptionWarnings } from './MacroStudies';
import { VerdictBadge } from './StudyResultView';

import { Terms } from './Term';
export type InspectTarget =
  | { kind: 'loading'; name: string }
  | { kind: 'error'; name: string; error: string; studyId?: string }
  | { kind: 'study'; name: string; result: StudyResult }
  | { kind: 'series'; name: string; series: Series };

export const LAYERS = ['glance', 'explain', 'prove'] as const;
export type Layer = (typeof LAYERS)[number];
const LAYER_LABEL: Record<Layer, string> = { glance: 'Glance', explain: 'Explain', prove: 'Prove' };

export function Inspector({
  target,
  layer,
  onLayer,
  onClose,
  symbol,
  onRetry,
}: {
  target: InspectTarget;
  layer: Layer;
  onLayer: (l: Layer) => void;
  onClose: () => void;
  symbol: (id: string) => string;
  onRetry?: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement)) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <aside className="inspector" aria-label={`Inspector: ${target.name}`}>
      <div className="insp-head">
        <div className="insp-title">
          <span className="insp-kicker">Inspect</span>
          <h2>{target.name}</h2>
        </div>
        {target.kind === 'study' && <VerdictBadge verdict={target.result.verdict} />}
        <button ref={closeRef} type="button" className="btn-x insp-close" onClick={onClose} aria-label="Close inspector" title="Close (Esc)">
          ×
        </button>
      </div>
      <div role="tablist" aria-label="Detail" className="insp-layers">
        {LAYERS.map((l) => (
          <button
            key={l}
            type="button"
            role="tab"
            id={`insp-tab-${l}`}
            aria-selected={layer === l}
            aria-controls="insp-panel"
            className="tab"
            onClick={() => onLayer(l)}
            onKeyDown={(e) => {
              const i = LAYERS.indexOf(l);
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                const next = LAYERS[(i + (e.key === 'ArrowRight' ? 1 : LAYERS.length - 1)) % LAYERS.length];
                onLayer(next);
                document.getElementById(`insp-tab-${next}`)?.focus();
              }
            }}
            tabIndex={layer === l ? 0 : -1}
          >
            {LAYER_LABEL[l]}
          </button>
        ))}
      </div>
      <div id="insp-panel" role="tabpanel" aria-labelledby={`insp-tab-${layer}`} className="insp-body">
        {target.kind === 'loading' && <State compact kind="loading" title="Running…">The result appears here when the API returns it.</State>}
        {target.kind === 'error' && (
          <State
            compact
            kind="error"
            title={`The API could not run this${target.studyId ? ` (${target.studyId})` : ''}`}
            error={target.error}
            action={onRetry ? { label: 'Retry', onClick: onRetry } : undefined}
          />
        )}
        {target.kind === 'study' && layer === 'glance' && <StudyGlance r={target.result} />}
        {target.kind === 'study' && layer === 'explain' && <StudyExplain r={target.result} symbol={symbol} />}
        {target.kind === 'study' && layer === 'prove' && <StudyProve r={target.result} />}
        {target.kind === 'series' && <SeriesLayer s={target.series} layer={layer} symbol={symbol} />}
      </div>
    </aside>
  );
}

// ---------- study layers ----------

export function HeadlineNumber({ r }: { r: StudyResult }) {
  const h = headline(r);
  if (!h) return <div className="muted">This result has no headline number; see Prove for everything it returned.</div>;
  return <NumberView hero stats={[h]} provenance={r.provenance} />;
}

function StudyGlance({ r }: { r: StudyResult }) {
  const q = question(r);
  return (
    <div className="insp-glance">
      {q && <p className="insp-question">{q}</p>}
      <HeadlineNumber r={r} />
      <AssumptionWarnings result={r} />
      <dl className="insp-facts mono small">
        <dt>Range</dt>
        <dd>
          {formatDay(r.range.from)} → {formatDay(r.range.to)}
        </dd>
        <dt>Data</dt>
        <dd>
          {r.provenance.length ? [...new Set(r.provenance.map(sourceName))].join(' · ') : <span className="error">no provenance returned</span>}
          {r.provenance.some((p) => p.sample) && <span className="tag-sample">sample</span>}
        </dd>
        <dt>Checks</dt>
        <dd>
          {r.method.assumptions.filter((a) => a.ok).length} of {r.method.assumptions.length} assumptions established
        </dd>
      </dl>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="insp-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function StudyExplain({ r, symbol }: { r: StudyResult; symbol: (id: string) => string }) {
  const e = explain(r, symbol);
  return (
    <div className="insp-explain">
      {e.measures && (
        <Section title="The question">
          <p>{e.measures}</p>
        </Section>
      )}
      {e.verdict && (
        <Section title="What the verdict means">
          <p>{e.verdict}</p>
        </Section>
      )}
      {e.number.length > 0 && (
        <Section title="Reading the number">
          {e.number.map((t, i) => (
            <p key={i}>{t}</p>
          ))}
        </Section>
      )}
      <Section title="Not established">
        {e.caveats.length ? (
          <ul className="insp-list">
            {e.caveats.map((t, i) => (
              <li key={i}>
                <span className="warn" aria-hidden="true">
                  !
                </span>{' '}
                {t}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Every assumption the method checks was established.</p>
        )}
      </Section>
      <Section title="The data">
        <ul className="insp-list">
          {e.data.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <button
      type="button"
      className="btn-ghost"
      onClick={() =>
        navigator.clipboard
          .writeText(text)
          .then(() => setState('done'))
          .catch(() => setState('failed'))
      }
    >
      <span aria-live="polite">{state === 'done' ? 'Copied' : state === 'failed' ? 'Copy failed: select the code' : label}</span>
    </button>
  );
}

function StudyProve({ r }: { r: StudyResult }) {
  const py = pythonWithContext(r);
  const stats = r.stats as LooseStat[];
  return (
    <div className="insp-prove">
      <ReproKey result={r} />
      <Section title="Method">
        <div className="mono small">
          {r.method.model} v{r.method.version}
        </div>
        {r.method.formula ? <pre className="insp-formula">{r.method.formula}</pre> : <p className="muted">No formula returned.</p>}
      </Section>
      {modelPayload(r) && (
        <Section title="Estimator and checks">
          <ul className="insp-list small">
            {proveLines(modelPayload(r)!).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Statistics">
        {stats.length ? (
          <table className="insp-table mono">
            <thead>
              <tr>
                <th scope="col">Stat</th>
                <th scope="col">Value</th>
                <th scope="col">Interval</th>
                <th scope="col">p</th>
                <th scope="col">q</th>
              </tr>
            </thead>
            <tbody>
              {stats.map((s, i) => (
                <tr key={i}>
                  <th scope="row">{s.name}</th>
                  <td>{fmtNum(s.value)}</td>
                  <td>{fmtCi(s.ci) ?? '—'}</td>
                  <td>{fmtP(s.p)}</td>
                  <td>{fmtP(s.q)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No statistics returned.</p>
        )}
      </Section>
      <Section title="Assumptions">
        {r.method.assumptions.length ? (
          <ul className="insp-list">
            {r.method.assumptions.map((a, i) => (
              <li key={i}>
                <span className={a.ok ? 'ok' : 'warn'}>{a.ok ? '✓ established' : '! not established'}</span> <strong>
                  <Terms text={a.name} />
                </strong>
                <div className="muted">{a.detail}</div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">The method lists no assumptions.</p>
        )}
      </Section>
      <Section title="Inputs">
        <ParamSummary studyId={r.studyId} params={r.params} limit={Infinity} />
        <dl className="insp-facts mono small">
          <FactRow k="from" v={r.range.from} />
          <FactRow k="to" v={r.range.to} />
        </dl>
      </Section>
      <Section title="Sources and cleaning">
        {r.provenance.length ? (
          <ul className="insp-list">
            {r.provenance.map((p, i) => (
              <li key={i} className="mono small">
                {sourceName(p)} · {p.endpoint}
                {p.sample && <span className="tag-sample">sample</span>}
                <div className="muted">
                  fetched {formatDay(p.fetchedAt)} {formatClock(p.fetchedAt)} · as of {formatDay(p.asOf)}
                </div>
                {p.cleaning.map((c, j) => (
                  <div key={j} className="insp-clean">
                    {c.kind.replace(/_/g, ' ')} ({c.count}): <span className="sans">{c.detail}</span>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        ) : (
          <p className="error">No provenance returned: these numbers cannot be traced to a source.</p>
        )}
      </Section>
      <Section title="Reproduce">
        {py ? (
          <>
            <div className="insp-actions">
              <CopyButton text={py} label="Copy as Python" />
            </div>
            <pre className="insp-code" tabIndex={0} aria-label="Python snippet">
              {py}
            </pre>
          </>
        ) : (
          <p className="muted">This study returned no Python snippet.</p>
        )}
      </Section>
    </div>
  );
}

function FactRow({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}

// ---------- a raw series ----------

function SeriesLayer({ s, layer, symbol }: { s: Series; layer: Layer; symbol: (id: string) => string }) {
  const g = seriesGlance(s);
  const p = s.provenance;
  if (layer === 'glance')
    return (
      <div className="insp-glance">
        <div className="insp-headline">
          <div className="insp-hl-label">
            {symbol(s.instrumentId)} {s.field}, latest
          </div>
          <div className="insp-hl-value">{g.last ? fmtNum(g.last[1]) : '—'}</div>
          <div className="mono small muted">{g.last ? `on ${formatDay(g.last[0])}` : 'no values in this range'}</div>
        </div>
        <dl className="insp-facts mono small">
          <FactRow k="Points" v={String(g.points)} />
          <FactRow k="Frequency" v={s.freq} />
          <dt>Data</dt>
          <dd>
            {sourceName(p)}
            {p.sample && <span className="tag-sample">sample</span>}
          </dd>
        </dl>
      </div>
    );
  if (layer === 'explain')
    return (
      <div className="insp-explain">
        <Section title="What this is">
          <p>
            The {s.field} of {symbol(s.instrumentId)} as the source reports it, at {s.freq} frequency. It is data, not a test: there is no verdict or
            interval.
          </p>
        </Section>
        <Section title="The data">
          <ul className="insp-list">
            <li>
              From {sourceName(p)}, as of {formatDay(p.asOf)}.
            </li>
            {p.cleaning.length ? p.cleaning.map((c, i) => <li key={i}>{c.detail}</li>) : <li>No cleaning steps were applied.</li>}
            {p.sample && <li>This is sample data, not a live fetch.</li>}
          </ul>
        </Section>
      </div>
    );
  return (
    <div className="insp-prove">
      <Section title="Request">
        <pre className="insp-code">{`GET /series?ids=${s.instrumentId}&field=${s.field}&freq=${s.freq}`}</pre>
      </Section>
      <Section title="Source">
        <dl className="insp-facts mono small">
          <FactRow k="source" v={sourceName(p)} />
          <FactRow k="endpoint" v={p.endpoint} />
          <FactRow k="fetched" v={p.fetchedAt} />
          <FactRow k="as of" v={p.asOf} />
          <FactRow k="sample" v={p.sample ? 'yes' : 'no'} />
        </dl>
      </Section>
      <Section title="Cleaning">
        {p.cleaning.length ? (
          <ul className="insp-list">
            {p.cleaning.map((c, i) => (
              <li key={i} className="mono small">
                {c.kind.replace(/_/g, ' ')} ({c.count}): <span className="sans">{c.detail}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No cleaning steps were applied.</p>
        )}
      </Section>
    </div>
  );
}
