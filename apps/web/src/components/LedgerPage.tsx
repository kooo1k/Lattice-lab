'use client';

// Research ledger (RL-02): every run recorded in a workspace, with its study, parameters, time, raw p, the q
// corrected for every test in the workspace, and its verdict; and on each result the pipeline it has cleared
// (Hypothesis → Robustness → Backtest → Paper). Every value is GET /ledger's.
import type { Instrument, StudyDef } from '@contracts';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, describeError, type LedgerResponse, type LedgerRun } from '@/lib/api';
import { fmtP, labelWords } from '@/lib/format';
import { studyDisplayName } from '@/lib/studyNames';
import { ALPHA, DERIVED_NAMES, fmtQ, pipeline, plainHypothesis, questionOf, type Stage } from '@/lib/ledger';
import { ParamSummary } from './ParamSummary';
import { formatClock, formatDay } from '@/lib/time';
import { verdictPill } from './ModelPage';
import { runLink } from '@/lib/linkChange';
import { LinkChange } from './LinkChange';
import { ReproKeyRun } from './ReproKey';
import { State } from './State';
import { AppPageHeader } from './AppPageHeader';
import { useWorkspaceList } from './WorkspaceSwitcher';
import { useEngineOffline } from './EngineBoundary';
import { NEEDS_ENGINE } from '@/lib/engineMode';

import { Term } from './Term';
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
  const offline = useEngineOffline();
  // Scripted and landing-page runs keep their own ledgers; the switcher shows the research workspaces only.
  const list = useWorkspaceList().filter((w) => !HIDDEN_WORKSPACES.has(w.id));
  const [ws, setWs] = useState('weekend');
  const [ledger, retry] = useLoad<LedgerResponse>(() => api.ledger(ws), ws);
  const [defs] = useLoad<StudyDef[]>(() => api.studies(), 'defs');
  const [insts] = useLoad<Instrument[]>(() => api.instruments(), 'instruments');
  const [open, setOpen] = useState<number | null>(null);
  const [show, setShow] = useState<Filter>('all');
  const studyName = (id: string) => studyDisplayName(id, labelWords((defs.status === 'ok' ? defs.value.find((d) => d.id === id)?.name : null) ?? id));
  const nameOf = (id: string) => (insts.status === 'ok' ? insts.value.find((i) => i.id === id)?.name : null) ?? DERIVED_NAMES[id] ?? id;
  const data = ledger.status === 'ok' ? ledger.value : null;
  // One row per test (the API counts re-runs on it). The survivor and correction counts are the API's own.
  const counts = useMemo(
    () => (data ? { all: data.runs.length, survive: data.survivorCount, fail: data.correctionTestCount - data.survivorCount } : { all: 0, survive: 0, fail: 0 }),
    [data],
  );
  const rows = useMemo(() => (data?.runs ?? []).filter((r) => show === 'all' || (show === 'survive' ? survives(r) : fails(r))), [data, show]);
  const runTexts = new Map(data?.runs.map((run) => {
    const question = questionOf(run);
    const title = typeof run.params.label === 'string' ? plainHypothesis(run.params.label) : null;
    const subject = question ? [...new Set([question.outcome, question.driver].filter(Boolean))].map(nameOf).join(' · ') : '';
    return [run.id, {
      latest: plainHypothesis(run.hypothesis),
      original: plainHypothesis(run.originalHypothesis),
      fallback: subject || title,
    }] as const;
  }));
  const showHypotheses = [...runTexts.values()].some(({ latest, original, fallback }) => latest || original || fallback);
  const columnCount = showHypotheses ? 9 : 8;
  const displayedWorkspace = offline ? data?.workspaceId?.split('.')[0] : ws;
  const wsName = list.find((w) => w.id === displayedWorkspace)?.name ?? (offline ? 'the recorded workspace' : ws);

  return (
    <div className="page ledger">
      <AppPageHeader title="Research ledger" metadata="Each p-value is corrected for the tests run in its workspace." />

      <div className="ledger-bar">
        <div className="ledger-filter" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" aria-pressed={show === f.id} onClick={() => setShow(f.id)} disabled={!data}>
              {f.label} <span className="ledger-count">{data ? counts[f.id] : ''}</span>
            </button>
          ))}
        </div>
        <div className="seg-v4" role="tablist" aria-label="Workspace">
          {list.map((w) => (
            <button key={w.id} type="button" role="tab" aria-selected={displayedWorkspace === w.id} onClick={() => setWs(w.id)} disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
              {w.name}
            </button>
          ))}
        </div>
      </div>

      {ledger.status === 'loading' && <State kind="loading" title="Reading the ledger…" />}
      {ledger.status === 'error' && <State kind="error" title="The ledger could not be read" error={ledger.error} action={{ label: 'Retry', onClick: retry }} />}
      {data && (
        <>
          {data.runs.length === 0 ? (
            <div className="empty-v4">
              No recorded runs in this browser yet.
            </div>
          ) : (
            <section className="card ledger-table" aria-label="Runs">
              <table className="table-v4">
                <colgroup>
                  <col style={{ width: '12%' }} />
                  {showHypotheses && <col style={{ width: '17%' }} />}
                  <col style={{ width: '13%' }} />
                  <col style={{ width: '9%' }} />
                  <col style={{ width: '6%' }} />
                  <col style={{ width: '9%' }} />
                  <col style={{ width: '9%' }} />
                  <col style={{ width: '5%' }} />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th>Study</th>
                    {showHypotheses && <th>Hypothesis</th>}
                    <th>Parameters</th>
                    <th>Time</th>
                    <th className="n">
                      <Term k="p">Raw p</Term>
                    </th>
                    <th className="n">
                      <Term k="q">Workspace q</Term>
                      <InfoTip label="What workspace q means">
                        q is each test&rsquo;s raw p corrected for the false discovery rate. {data.correctionTestCount} tests in the correction family for {wsName}. A test survives
                        correction when q is below {ALPHA}. Running the same test again counts once.
                      </InfoTip>
                    </th>
                    <th>Verdict</th>
                    <th className="n" title="Times the same test (study, parameters and data) was run again">
                      <Term k="rerun">Re-runs</Term>
                    </th>
                    <th>Pipeline</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={columnCount} className="dim">
                        No test in {wsName} matches this filter.
                      </td>
                    </tr>
                  )}
                  {rows.map((r) => {
                    const stages = pipeline(r, data.runs);
                    const isOpen = open === r.id;
                    return (
                      <Fragment key={r.id}>
                        <tr className={isOpen ? 'ledger-open' : undefined}>
                          <td>
                            <b>{studyName(r.studyId)}</b>
                            {r.statistic && <div className="dim small ledger-statistic" title={r.statistic}>{r.statistic}</div>}
                          </td>
                          {showHypotheses && <td className="ledger-hyp"><HypothesisCell text={runTexts.get(r.id)} /></td>}
                          <td className="ledger-params">
                            <ParamSummary studyId={r.studyId} params={r.params} nameOf={nameOf} limit={0} />
                          </td>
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
                            <td colSpan={columnCount}>
                              <div className="ledger-settings">
                                <span className="ledger-settings-k">Settings</span>
                                <ParamSummary studyId={r.studyId} params={r.params} nameOf={nameOf} limit={Infinity} />
                              </div>
                              <Tracker stages={stages} />
                              <ReproKeyRun run={r} workspaceId={ws} />
                              {(() => {
                                const link = runLink(r.studyId, r.params);
                                return link && <LinkChange studyId={r.studyId} link={link} range={r.range} nameOf={nameOf} workspaceId={ws} />;
                              })()}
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

type Filter = 'all' | 'survive' | 'fail';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'Listed tests' },
  { id: 'survive', label: 'Tests that survive correction' },
  { id: 'fail', label: 'Tests that do not survive correction' },
];
const survives = (r: LedgerRun) => r.workspaceQ != null && r.workspaceQ < ALPHA;
const fails = (r: LedgerRun) => r.workspaceQ != null && r.workspaceQ >= ALPHA;

/** The hypothesis the run was submitted with: the latest, and the first one when it was different. */
function HypothesisCell({ text }: { text?: { latest: string | null; original: string | null; fallback: string | null } }) {
  if (!text) return null;
  const { latest, original, fallback } = text;
  if (!latest && !original) return fallback ? <span>{fallback}</span> : null;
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
