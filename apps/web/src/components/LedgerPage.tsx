'use client';

// Research ledger as a notebook: one row per research question asked in a workspace (its note, the variants tried,
// the current verdict and pipeline stage), expanding to each variant's parameters, time, raw p, workspace q,
// verdict and re-runs, with the correction said in plain words, and a ranked p-value chart. Only deliberate runs
// (Run model, Run tests, Signal check) are meant to be recorded. Every value is GET /ledger's.
import type { Instrument, StudyDef } from '@contracts';
import Link from 'next/link';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, describeError, type LedgerResponse, type LedgerRun } from '@/lib/api';
import { fmtP } from '@/lib/format';
import { ALPHA, correctionWords, DERIVED_NAMES, fmtQ, paramWords, pipeline, questions, type Stage } from '@/lib/ledger';
import { formatClock, formatDay } from '@/lib/time';
import { verdictPill } from './ModelPage';
import { ReproKeyRun } from './ReproKey';
import { State } from './State';
import { useWorkspaceList } from './WorkspaceSwitcher';

/** Parameters naming what a question is about; the others distinguish its variants. */
const SUBJECT = new Set(['asset', 'y', 'x', 'driver', 'pool', 'series', 'cause', 'effect', 'terms']);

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
  const [open, setOpen] = useState<string | null>(null);
  const studyName = (id: string) => (defs.status === 'ok' ? defs.value.find((d) => d.id === id)?.name : null) ?? id.replace(/_/g, ' ');
  const nameOf = (id: string) => (insts.status === 'ok' ? insts.value.find((i) => i.id === id)?.name : null) ?? DERIVED_NAMES[id] ?? id;
  const data = ledger.status === 'ok' ? ledger.value : null;
  const qs = useMemo(() => (data ? questions(data.runs) : []), [data]);
  // The API lists one row per distinct test (re-runs counted on it); its own count is the correction's family size.
  const tests = useMemo(() => (data ? (data.distinctTestCount ?? data.runs.filter((r) => r.p != null).length) : 0), [data]);
  const subject = (r: LedgerRun) => {
    const keep = Object.fromEntries(Object.entries(r.params ?? {}).filter(([k]) => SUBJECT.has(k)));
    return paramWords(keep, nameOf);
  };
  const variantParams = (r: LedgerRun) => {
    const rest = Object.fromEntries(Object.entries(r.params ?? {}).filter(([k]) => !SUBJECT.has(k)));
    return paramWords(rest, nameOf);
  };
  const wsName = list.find((w) => w.id === ws)?.name ?? ws;

  return (
    <div className="page ledger">
      <header className="page-head">
        <div>
          <p className="page-kicker">Research ledger · the questions you tested</p>
          <h1 className="page-title">Research ledger</h1>
          <p className="page-sub">
            Each question asked in a workspace, the variants tried, and where it stands. Every p is corrected for all the tests run in the workspace; a result
            counts only if it survives that correction.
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
          {data.runs.some((r) => r.p != null) && <RankedP runs={data.runs} tests={tests} label={(r) => `${studyName(r.studyId)} · ${subject(r)}`} />}

          {data.runs.length === 0 ? (
            <div className="empty-v4">
              <b>No runs recorded in {wsName} yet.</b> Open the <Link href={`/app/${ws}`}>workspace</Link>; every study it runs is recorded here.
            </div>
          ) : (
            <section className="card ledger-table" aria-label="Research questions">
              <table className="table-v4 ledger-nb">
                <colgroup>
                  <col style={{ width: '30%' }} />
                  <col style={{ width: '24%' }} />
                  <col style={{ width: '8%' }} />
                  <col style={{ width: '13%' }} />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th>Question</th>
                    <th>Hypothesis note</th>
                    <th className="n">Variants</th>
                    <th>Current verdict</th>
                    <th>Pipeline stage</th>
                  </tr>
                </thead>
                <tbody>
                  {qs.map((q) => {
                    const r = q.latest;
                    const stages = pipeline(r, data.runs);
                    const isOpen = open === q.key;
                    const words = correctionWords(r.p, r.workspaceQ, tests);
                    return (
                      <Fragment key={q.key}>
                        <tr className={`ledger-q${isOpen ? ' ledger-open' : ''}`} onClick={() => setOpen(isOpen ? null : q.key)}>
                          <td>
                            <button type="button" className="ledger-toggle" aria-expanded={isOpen} onClick={(e) => (e.stopPropagation(), setOpen(isOpen ? null : q.key))}>
                              <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span> <b>{studyName(r.studyId)}</b>
                            </button>
                            <div className="dim small">{subject(r) || r.statistic || ''}</div>
                            {words && <div className={`ledger-corr small${r.workspaceQ != null && r.workspaceQ < ALPHA ? ' ok' : ''}`}>{words}</div>}
                          </td>
                          <td className="ledger-hyp">
                            <HypothesisCell latest={q.note} original={q.firstNote} />
                          </td>
                          <td className="n">{q.variants.length}</td>
                          <td>{r.verdict ? verdictPill(r.verdict) : <span className="dim">—</span>}</td>
                          <td>
                            <Tracker stages={stages} compact />
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="ledger-detail">
                            <td colSpan={5}>
                              <table className="ledger-variants">
                                <thead>
                                  <tr>
                                    <th>Variant</th>
                                    <th>Time</th>
                                    <th className="n">Raw p</th>
                                    <th className="n">Workspace q</th>
                                    <th>Verdict</th>
                                    <th className="n" title="Times this exact variant (parameters and data) was run again">Re-runs</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {q.variants.map((v) => (
                                    <Fragment key={v.id}>
                                      <tr>
                                        <td className="ledger-params">{variantParams(v) || 'default settings'}</td>
                                        <td className="nowrap">
                                          {formatDay(v.timestamp, false)} {formatClock(v.timestamp)}
                                        </td>
                                        <td className="n">{v.p != null ? fmtP(v.p) : '—'}</td>
                                        <td className={`n${v.workspaceQ != null && v.workspaceQ < ALPHA ? ' ledger-survive' : ''}`}>{v.workspaceQ != null ? fmtQ(v.workspaceQ) : '—'}</td>
                                        <td>{v.verdict ? verdictPill(v.verdict) : <span className="dim">—</span>}</td>
                                        <td className="n">{v.rerunCount ?? '—'}</td>
                                      </tr>
                                      <tr className="ledger-variant-foot">
                                        <td colSpan={6}>
                                          <span className="dim small">{correctionWords(v.p, v.workspaceQ, tests) ?? 'No p-value for this run.'}</span>
                                          <ReproKeyRun run={v} />
                                          {rowExtra?.(v)}
                                        </td>
                                      </tr>
                                    </Fragment>
                                  ))}
                                </tbody>
                              </table>
                              <Tracker stages={stages} />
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
        The API keeps one ledger per workspace. Open a question to see each variant and why each pipeline stage passed, stopped or is locked.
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

/**
 * Each distinct test's raw p, smallest first, on a log scale, with the Benjamini–Hochberg line (rank ÷ tests × 0.05)
 * the workspace correction compares them against. Tests whose workspace q is below 0.05 are highlighted.
 */
function RankedP({ runs, tests, label }: { runs: LedgerRun[]; tests: number; label: (r: LedgerRun) => string }) {
  const pts = runs.filter((r) => r.p != null).sort((a, b) => (a.p as number) - (b.p as number));
  const [hover, setHover] = useState<number | null>(null);
  if (!pts.length) return null;
  const n = Math.max(tests, pts.length);
  const W = 1300;
  const H = 210;
  const m = { l: 52, r: 16, t: 12, b: 30 };
  const floor = 1e-4;
  const ly = (v: number) => Math.log10(Math.max(floor, Math.min(1, v)));
  const sx = (i: number) => m.l + (pts.length === 1 ? 0.5 : i / (pts.length - 1)) * (W - m.l - m.r);
  const sy = (v: number) => m.t + ((0 - ly(v)) / (0 - Math.log10(floor))) * (H - m.t - m.b);
  const line = pts.map((_, i) => `${sx(i)},${sy(((i + 1) / n) * ALPHA)}`).join(' ');
  const stand = pts.filter((r) => r.workspaceQ != null && r.workspaceQ < ALPHA).length;
  const hp = hover != null ? pts[hover] : null;
  return (
    <section className="card ledger-chart" aria-label="Ranked p-values">
      <div className="ledger-chart-head">
        <h2>Which results stand out after correction</h2>
        <span className="dim small">
          {pts.length} tests ranked by raw p · line: the correction threshold · {stand ? `${stand} highlighted with workspace q below ${ALPHA}` : `none has workspace q below ${ALPHA}`}
        </span>
      </div>
      <div className="ledger-chart-plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${pts.length} raw p-values ranked, with the correction line; ${stand} stand out`} onMouseLeave={() => setHover(null)}>
          {[1, 0.1, 0.01, 0.001, 0.0001].map((v) => (
            <g key={v}>
              <line x1={m.l} x2={W - m.r} y1={sy(v)} y2={sy(v)} className="cmp-grid" />
              <text x={m.l - 6} y={sy(v) + 3.5} textAnchor="end" className="cmp-tick">
                {v >= 0.01 ? v : v.toExponential(0).replace('e-', 'e−')}
              </text>
            </g>
          ))}
          <line x1={m.l} x2={W - m.r} y1={sy(ALPHA)} y2={sy(ALPHA)} className="ledger-alpha" />
          <text x={W - m.r} y={sy(ALPHA) - 4} textAnchor="end" className="cmp-tick">
            {ALPHA} uncorrected
          </text>
          <polyline points={line} className="ledger-bh" />
          {pts.map((r, i) => {
            const on = r.workspaceQ != null && r.workspaceQ < ALPHA;
            return (
              <g key={r.id} onMouseEnter={() => setHover(i)}>
                <rect x={sx(i) - 6} y={m.t} width={12} height={H - m.t - m.b} fill="transparent" />
                <circle cx={sx(i)} cy={sy(r.p as number)} r={on ? 4.5 : 3.5} className={on ? 'ledger-pt on' : 'ledger-pt'} />
              </g>
            );
          })}
          <text x={(m.l + W - m.r) / 2} y={H - 6} textAnchor="middle" className="cmp-tick">
            Tests, smallest raw p first
          </text>
        </svg>
        {hp && (
          <div className="ledger-chart-tip" style={{ left: `${Math.min(80, Math.max(16, (sx(hover!) / W) * 100))}%` }} role="tooltip">
            <b>{label(hp)}</b>
            <div>{correctionWords(hp.p, hp.workspaceQ, tests)}</div>
          </div>
        )}
      </div>
    </section>
  );
}
