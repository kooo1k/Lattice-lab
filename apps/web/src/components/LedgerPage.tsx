'use client';

// Research ledger (RL-02): every run recorded in a workspace, with its study, parameters, time, raw p, the q
// corrected for every test in the workspace, and its verdict; and on each result the pipeline it has cleared
// (Hypothesis → Robustness → Backtest → Paper). Every value is GET /ledger's.
import type { Instrument, StudyDef } from '@contracts';
import Link from 'next/link';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, describeError, type LedgerResponse, type LedgerRun } from '@/lib/api';
import { fmtP } from '@/lib/format';
import { ALPHA, DERIVED_NAMES, fmtQ, latestTests, paramWords, pipeline, plainHypothesis, survivors, type Stage } from '@/lib/ledger';
import { formatClock, formatDay } from '@/lib/time';
import { verdictPill } from './ModelPage';
import { ReproKeyRun } from './ReproKey';
import { State } from './State';
import { useWorkspaceList } from './WorkspaceSwitcher';

/** An ⓘ button whose explanation shows on hover or focus. */
function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="info-tip">
      <button type="button" aria-label={label} className="info-tip-btn">
        ⓘ
      </button>
      <span role="tooltip" className="info-tip-body">
        {children}
      </span>
    </span>
  );
}

type Load<T> = { status: 'loading' } | { status: 'ok'; value: T } | { status: 'error'; error: string };

function useLoad<T>(fn: () => Promise<T>, key: string): [Load<T>, () => void] {
  const [state, setState] = useState<Load<T>>({ status: 'loading' });
  const [seq, setSeq] = useState(0);
  useEffect(() => {
    let alive = true;
    setState({ status: 'loading' });
    fn()
      .then((value) => alive && setState({ status: 'ok', value }))
      .catch((e) => alive && setState({ status: 'error', error: describeError(e) }));
    return () => {
      alive = false;
    };
  }, [key, seq]); // eslint-disable-line react-hooks/exhaustive-deps
  return [state, () => setSeq((n) => n + 1)];
}

export function LedgerPage({ rowExtra }: { rowExtra?: (run: LedgerRun) => ReactNode }) {
  // Scripted and landing-page runs keep their own ledgers; the switcher shows the research workspaces only.
  const list = useWorkspaceList().filter((w) => !HIDDEN_WORKSPACES.has(w.id));
  const [ws, setWs] = useState('weekend');
  const [ledger, retry] = useLoad<LedgerResponse>(() => api.ledger(ws), ws);
  const [defs] = useLoad<StudyDef[]>(() => api.studies(), 'defs');
  const [insts] = useLoad<Instrument[]>(() => api.instruments(), 'instruments');
  const [open, setOpen] = useState<number | null>(null);
  const studyName = (id: string) => (defs.status === 'ok' ? defs.value.find((d) => d.id === id)?.name : null) ?? id.replace(/_/g, ' ');
  const nameOf = (id: string) => (insts.status === 'ok' ? insts.value.find((i) => i.id === id)?.name : null) ?? DERIVED_NAMES[id] ?? id;
  const data = ledger.status === 'ok' ? ledger.value : null;
  const survive = useMemo(() => (data ? survivors(data.runs) : 0), [data]);
  const tests = useMemo(() => (data ? latestTests(data.runs).length : 0), [data]);
  const wsName = list.find((w) => w.id === ws)?.name ?? ws;

  return (
    <div className="page ledger">
      <header className="page-head">
        <div>
          <p className="page-kicker">Research ledger · every test, recorded</p>
          <h1 className="page-title">Research ledger</h1>
          <p className="page-sub">
            Every run in a workspace, with each p corrected for all the tests run there. A result counts only if it survives that correction.
          </p>
        </div>
        <div className="seg-v4" role="tablist" aria-label="Workspace">
          {list.map((w) => (
            <button key={w.id} type="button" role="tab" aria-selected={ws === w.id} onClick={() => setWs(w.id)}>
              {w.name}
            </button>
          ))}
        </div>
      </header>

      {ledger.status === 'loading' && <State kind="loading" title="Reading the ledger…" />}
      {ledger.status === 'error' && <State kind="error" title="The ledger could not be read" error={ledger.error} action={{ label: 'Retry', onClick: retry }} />}
      {data && (
        <>
          <section className="card ledger-summary" aria-label="Summary">
            <p className="ledger-headline" data-testid="ledger-summary">
              <b>{tests}</b> {tests === 1 ? 'test' : 'tests'} · <b>{survive}</b> {survive === 1 ? 'survives' : 'survive'} correction
              <InfoTip label="How these are counted">
                A test is one study on one set of parameters and data; re-runs of it count once. {wsName} has {data.runs.length} recorded{' '}
                {data.runs.length === 1 ? 'run' : 'runs'} of {tests} distinct {tests === 1 ? 'test' : 'tests'} with a p-value. q is each test&rsquo;s p corrected for the false
                discovery rate across every test in the workspace ({data.testCount} counted by the API); a test survives when q is below {ALPHA}.
              </InfoTip>
            </p>
          </section>

          {data.runs.length === 0 ? (
            <div className="empty-v4">
              <b>No runs recorded in {wsName} yet.</b> Open the <Link href={`/app/${ws}`}>workspace</Link>; every study it runs is recorded here.
            </div>
          ) : (
            <section className="card ledger-table" aria-label="Runs">
              <table className="table-v4">
                <colgroup>
                  <col style={{ width: '12%' }} />
                  <col style={{ width: '17%' }} />
                  <col style={{ width: '15%' }} />
                  <col style={{ width: '9%' }} />
                  <col style={{ width: '6%' }} />
                  <col style={{ width: '7%' }} />
                  <col style={{ width: '9%' }} />
                  <col style={{ width: '5%' }} />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th>Study</th>
                    <th>Hypothesis</th>
                    <th>Parameters</th>
                    <th>Time</th>
                    <th className="n">Raw p</th>
                    <th className="n">Workspace q</th>
                    <th>Verdict</th>
                    <th className="n" title="Times the same test (study, parameters and data) was run again">Re-runs</th>
                    <th>Pipeline</th>
                  </tr>
                </thead>
                <tbody>
                  {data.runs.map((r) => {
                    const stages = pipeline(r, data.runs);
                    const isOpen = open === r.id;
                    return (
                      <Fragment key={r.id}>
                        <tr className={isOpen ? 'ledger-open' : undefined}>
                          <td>
                            <b>{studyName(r.studyId)}</b>
                            {r.statistic && <div className="dim small">{r.statistic}</div>}
                          </td>
                          <td className="ledger-hyp">
                            <HypothesisCell latest={plainHypothesis(r.hypothesis)} original={plainHypothesis(r.originalHypothesis)} />
                          </td>
                          <td className="ledger-params">{paramWords(r.params, nameOf) || '—'}</td>
                          <td className="nowrap">
                            {formatDay(r.timestamp, false)} {formatClock(r.timestamp)}
                          </td>
                          <td className="n">{r.p != null ? fmtP(r.p) : '—'}</td>
                          <td className={`n${r.workspaceQ != null && r.workspaceQ < ALPHA ? ' ledger-survive' : ''}`}>{r.workspaceQ != null ? fmtQ(r.workspaceQ) : '—'}</td>
                          <td>{r.verdict ? verdictPill(r.verdict) : <span className="dim">—</span>}</td>
                          <td className="n">{r.rerunCount != null ? r.rerunCount : '—'}</td>
                          <td>
                            <button type="button" className="ledger-pipe" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.id)} title="Show the pipeline">
                              <Tracker stages={stages} compact />
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="ledger-detail">
                            <td colSpan={9}>
                              <Tracker stages={stages} />
                              <ReproKeyRun run={r} />
                              {rowExtra?.(r)}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
      <p className="dim small ledger-foot">
        The API keeps one ledger per workspace and lists its runs newest first. Click a pipeline to see why each stage passed, stopped or is locked.
      </p>
    </div>
  );
}

const HIDDEN_WORKSPACES = new Set(['qa', 'landing', 'loadtest']);

/** The hypothesis the run was submitted with: the latest, and the first one when it was different. */
function HypothesisCell({ latest, original }: { latest: string | null; original: string | null }) {
  if (!latest && !original) return <span className="dim">—</span>;
  const changed = !!original && !!latest && original !== latest;
  return (
    <>
      <span className="ledger-hyp-text">{latest ?? original}</span>
      {changed && (
        <span className="dim small ledger-hyp-orig" title={original}>
          first: {original}
        </span>
      )}
    </>
  );
}

const STATE_WORDS = { passed: 'passed', failed: 'stopped here', locked: 'locked', next: 'next' } as const;

export function Tracker({ stages, compact = false }: { stages: Stage[]; compact?: boolean }) {
  return (
    <ol className={`tracker${compact ? ' tracker-compact' : ''}`} aria-label="Pipeline">
      {stages.map((s, i) => (
        <li key={s.name} className={`tracker-${s.state}`} title={`${s.name}: ${STATE_WORDS[s.state]}. ${s.why}`}>
          {i > 0 && <span className="tracker-arrow" aria-hidden="true">→</span>}
          <span className="tracker-dot" aria-hidden="true" />
          {(!compact || s.state !== 'locked') && <span className="tracker-name">{s.name}</span>}
          {compact && s.state === 'locked' && <span className="sr-only">{s.name}</span>}
          {!compact && (
            <span className="tracker-why">
              <b>{STATE_WORDS[s.state]}</b> {s.why}
            </span>
          )}
          {compact && <span className="sr-only">: {STATE_WORDS[s.state]}</span>}
        </li>
      ))}
    </ol>
  );
}
