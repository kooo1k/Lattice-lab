'use client';

// The Workstation model page (step b, single column): the question and its controls, a one-row headline strip, the
// main evidence side by side (the pass-through scatter beside the time panes on one time axis), and one row of tabs
// for the secondary material. Every number is the API's: the model fit, the weekend-gap study and the research
// ledger. Nothing is estimated here; the page picks, formats and places.
import type { ModelPayload, Provenance, StudyResult } from '@contracts';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type LedgerRun } from '@/lib/api';
import { cleaningLog } from '@/lib/bottomTabs';
import { largestOutliers, marks, placeLabels, textWidth } from '@/lib/density';
import { fmtNum, fmtP } from '@/lib/format';
import { DERIVED_NAMES, fmtQ, paramWords, plainIds } from '@/lib/ledger';
import { diagnostic, firstRegressor, fmtMove, outsideBand, outsidePI, signed, termLabel, type ModelRow, type Unit } from '@/lib/modelFit';
import { feedLabel, SOURCE_LABEL } from '@/lib/provenance';
import { formatClock, formatDay } from '@/lib/time';
import { V4 } from '@/lib/theme';
import { modelUnits } from '@/lib/units';
import { weekendHeadline, type WeekendContrast } from '@/lib/weekend';
import { ApiCallsInline } from './ApiCallsPanel';
import { CleaningLog } from './BottomPanel';
import { CoefficientsTable, ComparisonTable, DataTable, DiagnosticRow, DiagnosticsTable, FitSummary, Panes } from './ModelFitView';
import { verdictPill } from './ModelPage';
import { ReproKey } from './ReproKey';
import type { RegimeFit } from './Companions';

/** The API's evidence note: how far the result is from changing its answer. */
export interface EvidenceNote {
  text: string;
  measure?: string;
  unit?: string;
  sampleSize?: number;
  observedEffect?: number | null;
  minimumDetectableEffect?: number | null;
  additionalObservations?: number | string | null;
  closestCheck?: { label: string; value: number; threshold: number; direction: 'at_least' | 'at_most' } | null;
}

/** The note from a weekend-gap result (payload.data) or a model fit (a JSON string in params). */
export function evidenceOf(r: StudyResult | null | undefined): EvidenceNote | null {
  if (!r) return null;
  const data = (r.payload as { data?: { evidenceNote?: unknown } }).data;
  let raw: unknown = data?.evidenceNote ?? r.params?.evidenceNote ?? null;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw && typeof raw === 'object' && typeof (raw as EvidenceNote).text === 'string' ? (raw as EvidenceNote) : null;
}

/** The weekend-gap study's detected break, when it found one. */
export function breakOf(r: StudyResult | null | undefined): { date: string; p: number | null } | null {
  const b = (r?.payload as { data?: { detectedBreak?: { date?: string; p?: number } | null } } | undefined)?.data?.detectedBreak;
  return b && typeof b.date === 'string' ? { date: b.date, p: typeof b.p === 'number' ? b.p : null } : null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

type Tab = 'Diagnostics' | 'Experiments' | 'Data & cleaning' | 'Provenance';
const TABS: Tab[] = ['Diagnostics', 'Experiments', 'Data & cleaning', 'Provenance'];

export interface ModelWorkspaceProps {
  kicker: ReactNode;
  question: string;
  sub?: string;
  /** The asset (Weekend gap) or outcome picker, left of the title. */
  asset: ReactNode;
  /** The model settings, shown in a popover. */
  settings: ReactNode;
  /** Copy as Python, Backtest, Share as Blink. */
  share: ReactNode;
  onRun: () => void;
  running: boolean;
  result: StudyResult | null;
  /** The weekend-gap study (Weekend gap only): the out-of-sample test, the break, the evidence note. */
  gap: StudyResult | null;
  contrast: WeekendContrast | null;
  /** Loading, error or empty state in place of the evidence. */
  state?: ReactNode;
  banner?: ReactNode;
  fits?: Record<'calm' | 'stressed', RegimeFit>;
  cleaning: { usedBy: string; provenance: StudyResult['provenance'] }[];
  workspaceId: string;
  unitWord: [string, string];
  studyName: (id: string) => string;
  instrumentName: (id: string) => string;
  /** Opens the chart workbench (every series and analysis on stacked panes). */
  onCharts: () => void;
}

export function ModelWorkspace(props: ModelWorkspaceProps) {
  const { result, gap, contrast } = props;
  const p = result?.payload.kind === 'model' ? (result.payload as ModelPayload) : null;
  const u = useMemo(() => modelUnits(result), [result]);
  const [tab, setTab] = useState<Tab>('Diagnostics');
  const [picked, setPicked] = useState<ModelRow | null>(null);
  const tabsRef = useRef<HTMLElement>(null);
  const brk = breakOf(gap);
  const reg = p ? firstRegressor(p) : null;

  return (
    <div className="mw">
      <header className="mw-top">
        <div className="mw-title">
          <p className="page-kicker">{props.kicker}</p>
          <div className="mw-asset">{props.asset}</div>
          <h1 className="page-title">{props.question}</h1>
          {props.sub && <p className="page-sub">{props.sub}</p>}
        </div>
        <div className="mw-actions">
          <Popover label="Model settings">{props.settings}</Popover>
          <button
            type="button"
            className="action-button"
            onClick={() => {
              setTab('Experiments');
              tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          >
            Compare runs
          </button>
          <button type="button" className="btn-primary mw-run" onClick={props.onRun} disabled={props.running}>
            {props.running ? 'Running…' : 'Run model'}
          </button>
        </div>
      </header>

      {p && <Formula p={p} share={props.share} />}
      {props.banner}

      {props.state ?? (p && result ? (
        <>
          <HeadlineStrip result={result} p={p} gap={gap} contrast={contrast} unitWord={props.unitWord} />
          {contrast && <p className="mw-lede">{weekendHeadline(contrast)}</p>}
          <div className="mw-evidence">
            <section className="card mw-scatter" aria-label="Pass-through scatter">
              <div className="mw-card-head">
                <h2>Pass-through</h2>
                <span className="dim">each {props.unitWord[0]} · fit with 95% prediction band</span>
              </div>
              {reg && <Scatter p={p} xKey={reg.id} xName={termLabel(reg.label)} ux={u.x(reg.id)} uy={u.y} brk={brk} onPick={setPicked} />}
            </section>
            <section className="card mw-time" aria-label="Time series">
              <div className="mw-card-head">
                <h2>Over time</h2>
                <span className="dim">one time axis · shared crosshair · click a {props.unitWord[0]} for its values</span>
                <button type="button" className="wb-link mw-more" onClick={props.onCharts}>
                  Charts and tests →
                </button>
              </div>
              <Panes p={p} u={u} linked title={`${p.spec.y} over time`} fits={props.fits} compact breakAt={brk} onPick={setPicked} />
            </section>
          </div>

          <section className="card mw-tabs" aria-label="Model details" ref={tabsRef}>
            <div className="tabs-v4" role="tablist" aria-label="Model details">
              {TABS.map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
                  {t}
                </button>
              ))}
            </div>
            <div className="mw-tabpanel" role="tabpanel" aria-label={tab}>
              {tab === 'Diagnostics' && (
                <>
                  <DiagnosticRow p={p} unit={u.y} extended />
                  <div className="mw-diag-grid">
                    <div>
                      <h3>Checks</h3>
                      <DiagnosticsTable p={p} />
                    </div>
                    <div>
                      <h3>Coefficients</h3>
                      <CoefficientsTable result={result} />
                      <h3>Fit</h3>
                      <FitSummary result={result} />
                      <h3>Against simpler models</h3>
                      <ComparisonTable p={p} />
                    </div>
                  </div>
                </>
              )}
              {tab === 'Experiments' && <Experiments workspaceId={props.workspaceId} studyName={props.studyName} instrumentName={props.instrumentName} />}
              {tab === 'Data & cleaning' && (
                <div className="mw-data">
                  <DataTable p={p} u={u} />
                  <CleaningLog log={cleaningLog([...props.cleaning, { usedBy: 'Model', provenance: result.provenance }, ...(gap ? [{ usedBy: 'Out-of-sample test', provenance: gap.provenance }] : [])])} />
                </div>
              )}
              {tab === 'Provenance' && <ProvenancePanel results={[result, gap].filter((r): r is StudyResult => !!r)} studyName={props.studyName} />}
            </div>
          </section>
          <p className="mw-disclaimer dim">Statistical association is not a trading recommendation.</p>
        </>
      ) : null)}

      {picked && p && result && (
        <WeekDrawer row={picked} p={p} result={result} u={u} brk={brk} unitWord={props.unitWord} onClose={() => setPicked(null)} />
      )}
    </div>
  );
}

/** The model as an equation, with its estimator, and the share actions. */
function Formula({ p, share }: { p: ModelPayload; share: ReactNode }) {
  const regs = p.spec.terms.filter((t) => t.role === 'regressor' || !t.role);
  const est = p.spec.estimator === 'HAC' ? `OLS · Newey–West SE${p.spec.hacLags ? `, ${p.spec.hacLags} lags` : ''}` : 'OLS';
  return (
    <div className="mw-formula">
      <span className="dim">Model</span>
      <code>
        {p.spec.y} = β₀{regs.map((t, i) => ` + β${String.fromCharCode(0x2081 + i)} · ${termLabel(t.label)}`).join('')} + ε
      </code>
      <span className="mw-chip">{est}</span>
      <span className="mw-share">{share}</span>
    </div>
  );
}

function Cell({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="mw-cell">
      <span className="mw-k">{k}</span>
      {children}
    </div>
  );
}

function HeadlineStrip({ result, p, gap, contrast, unitWord }: { result: StudyResult; p: ModelPayload; gap: StudyResult | null; contrast: WeekendContrast | null; unitWord: [string, string] }) {
  const reg = firstRegressor(p);
  const c = p.coefficients.find((k) => k.term === reg?.id);
  const q = num(result.params?.workspaceQ);
  const tests = num(result.params?.workspaceTestCount);
  const placebo = diagnostic(p, 'placebo');
  const note = evidenceOf(gap) ?? evidenceOf(result);
  const wf = p.walkForward;
  const verdict = gap?.verdict ?? result.verdict;
  return (
    <section className="card mw-strip" aria-label="Headline answer">
      <Cell k="Verdict">
        <span>{verdictPill(verdict)}</span>
        {gap && result.verdict && result.verdict !== gap.verdict && <span className="mw-sub">model fit: {verdictPill(result.verdict, ' pill-sm')}</span>}
      </Cell>
      <Cell k={`β · ${reg ? termLabel(reg.label) : 'driver'}`}>
        <span className="mw-big">{c ? signed(c.estimate, 3) : '—'}</span>
        <span className="mw-sub">pass-through</span>
        {c && (
          <span className="mw-sub">
            95% CI {signed(c.ciLow, 2)} to {signed(c.ciHigh, 2)}
          </span>
        )}
      </Cell>
      <Cell k="Inference">
        {c ? (
          <dl className="mw-dl">
            <dt>SE</dt>
            <dd>{fmtNum(c.se, 3)}</dd>
            <dt>t</dt>
            <dd>{fmtNum(c.t, 2)}</dd>
            <dt>p</dt>
            <dd>{fmtP(c.p)}</dd>
            <dt>q</dt>
            <dd title={tests != null ? `Corrected for ${tests} tests in this workspace` : undefined}>{q != null ? fmtQ(q) : '—'}</dd>
          </dl>
        ) : (
          <span className="dim">—</span>
        )}
        {tests != null && <span className="mw-sub">q across {tests} tests here</span>}
      </Cell>
      <Cell k={contrast ? 'Out of sample vs pre-open price' : 'Out of sample direction'}>
        {contrast?.gain ? (
          <>
            <span className={`mw-mid ${contrast.edge === 'some' ? 'pos' : 'neg'}`}>{contrast.edge === 'some' ? 'Edge' : 'No edge'}</span>
            <span className="mw-sub">
              gain {signed(contrast.gain.value, 2)}
              {contrast.gain.ci && ` [${signed(contrast.gain.ci[0], 2)}, ${signed(contrast.gain.ci[1], 2)}]`} %² · p {fmtP(contrast.gain.p)}
            </span>
            {contrast.heldOut != null && <span className="mw-sub">{contrast.heldOut} held-out {unitWord[1]}</span>}
          </>
        ) : wf.points.length ? (
          <>
            <span className="mw-mid">
              {wf.points.filter((x) => x.hit).length} of {wf.points.length}
            </span>
            <span className="mw-sub">
              held-out {unitWord[1]} called right{wf.ciLow != null && wf.ciHigh != null && ` · ${Math.round(wf.ciLow * 100)}–${Math.round(wf.ciHigh * 100)}%`}
            </span>
          </>
        ) : (
          <span className="dim">Not returned</span>
        )}
      </Cell>
      <Cell k="Placebo">
        <span className={`mw-mid ${placebo?.pass ? 'pos' : placebo?.pass === false ? 'neg' : ''}`}>p {fmtP(placebo?.p ?? p.placebo.p)}</span>
        <span className="mw-sub">
          real fit {fmtNum(p.placebo.observed, 2)} against {p.placebo.shuffled.length} shifted timings
        </span>
      </Cell>
      <Cell k="What would change the verdict">
        {note ? (
          <>
            <span className="mw-note">{note.text}</span>
            {note.closestCheck && (
              <span className="mw-sub">
                {note.closestCheck.label}: {fmtP(note.closestCheck.value)}, needs {note.closestCheck.direction === 'at_least' ? 'at least' : 'at most'} {fmtP(note.closestCheck.threshold)}
              </span>
            )}
            {typeof note.additionalObservations === 'number' && <span className="mw-sub">about {note.additionalObservations} more {unitWord[1]}</span>}
          </>
        ) : (
          <span className="dim">Not returned for this result</span>
        )}
      </Cell>
    </section>
  );
}

/** The pass-through scatter: every row, the fit with its 95% prediction band, the β = 1 line, and the rows after the
 * detected break shaded. At most six rows are labelled: the largest misses outside ±2σ. */
function Scatter({ p, xKey, xName, ux, uy, brk, onPick }: { p: ModelPayload; xKey: string; xName: string; ux: Unit; uy: Unit; brk: { date: string; p: number | null } | null; onPick: (r: ModelRow) => void }) {
  const [ref, setRef] = useState<HTMLDivElement | null>(null);
  const [w, setW] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!ref) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(ref);
    return () => ro.disconnect();
  }, [ref]);
  const rows = p.series.filter((r) => Number.isFinite(r.x[xKey]));
  const H = 500;
  const M = { l: 48, r: 14, t: 10, b: 40 };
  const ext = (v: number[]): [number, number] => {
    const lo = Math.min(...v);
    const hi = Math.max(...v);
    const d = (hi - lo || 1) * 0.06;
    return [lo - d, hi + d];
  };
  const dx = ext(rows.map((r) => r.x[xKey]));
  const dy = ext(rows.flatMap((r) => [r.y, r.piLow, r.piHigh]));
  const sx = (v: number) => M.l + ((v - dx[0]) / (dx[1] - dx[0])) * (w - M.l - M.r);
  const sy = (v: number) => H - M.b - ((v - dy[0]) / (dy[1] - dy[0])) * (H - M.t - M.b);
  const ticks = (lo: number, hi: number) => {
    const raw = (hi - lo) / 5;
    const pw = Math.pow(10, Math.floor(Math.log10(raw)));
    const m = raw / pw;
    const step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * pw;
    const out: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v / step) * step);
    return out;
  };
  const sorted = [...rows].sort((a, b) => a.x[xKey] - b.x[xKey]);
  const band = `${sorted.map((r, i) => `${i ? 'L' : 'M'}${sx(r.x[xKey]).toFixed(1)},${sy(r.piHigh).toFixed(1)}`).join('')}${sorted
    .slice()
    .reverse()
    .map((r) => `L${sx(r.x[xKey]).toFixed(1)},${sy(r.piLow).toFixed(1)}`)
    .join('')}Z`;
  const line = sorted.map((r, i) => `${i ? 'L' : 'M'}${sx(r.x[xKey]).toFixed(1)},${sy(r.fitted).toFixed(1)}`).join('');
  const tb = brk ? Date.parse(brk.date) : null;
  const after = (r: ModelRow) => tb != null && Date.parse(r.date) >= tb;
  // Full pass-through (β = 1) only means something when both axes share a unit.
  const sameUnit = ux === uy;
  const lo = Math.max(dx[0], dy[0]);
  const hi = sameUnit ? Math.min(dx[1], dy[1]) : lo;
  const mk = marks(rows.length);
  const labels =
    w > 0
      ? placeLabels(
          largestOutliers(rows, (r) => r.stdResid, outsideBand, 6).map((i) => {
            const r = rows[i];
            const text = formatDay(r.date, false);
            const tw = textWidth(text);
            const cx = sx(r.x[xKey]);
            const right = cx + 7 + tw <= w - M.r;
            const ty = sy(r.y) + 4;
            return { key: i, x: right ? cx + 7 : cx - 7 - tw, y: ty - 10, w: tw, h: 12, text, tx: right ? cx + 7 : cx - 7, ty, anchor: (right ? 'start' : 'end') as 'start' | 'end' };
          }),
        ).slice(0, 6)
      : [];
  const hv = hover != null ? rows[hover] : null;
  return (
    <div className="mw-scatter-plot" ref={setRef}>
      <div className="mw-legend">
        <span>
          <i className="mw-dot" /> {brk ? 'before the break' : 'observed'}
        </span>
        {brk && (
          <span>
            <i className="mw-dot mw-dot-after" /> from {formatDay(brk.date, false)}
          </span>
        )}
        <span>
          <i className="mw-dot mw-dot-out" /> outside 95% band
        </span>
        <span>
          <i className="mw-line" /> fit
        </span>
        {sameUnit && (
          <span>
            <i className="mw-line mw-line-dash" /> β = 1
          </span>
        )}
      </div>
      {w > 0 && rows.length > 1 && (
        <svg width={w} height={H} role="img" aria-label={`${p.spec.y} against ${xName}, ${rows.length} points. Select a point for its values.`}>
          {ticks(...dy).map((v) => (
            <g key={`y${v}`}>
              <line x1={M.l} x2={w - M.r} y1={sy(v)} y2={sy(v)} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
              <text x={M.l - 6} y={sy(v) + 3.5} className="mf-tick" textAnchor="end">
                {fmtMove(v, uy, 0)}
              </text>
            </g>
          ))}
          {ticks(...dx).map((v) => (
            <g key={`x${v}`}>
              <line x1={sx(v)} x2={sx(v)} y1={M.t} y2={H - M.b} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
              <text x={sx(v)} y={H - M.b + 14} className="mf-tick" textAnchor="middle">
                {fmtMove(v, ux, 0)}
              </text>
            </g>
          ))}
          <text x={(M.l + w - M.r) / 2} y={H - 6} className="mf-axis-label" textAnchor="middle">
            {xName}
          </text>
          <text x={12} y={(M.t + H - M.b) / 2} className="mf-axis-label" textAnchor="middle" transform={`rotate(-90 12 ${(M.t + H - M.b) / 2})`}>
            {p.spec.y}
          </text>
          <path d={band} fill={V4.band} />
          {hi > lo && <line x1={sx(lo)} y1={sy(lo)} x2={sx(hi)} y2={sy(hi)} stroke={V4.axis} strokeWidth={1.2} strokeDasharray="5 4" />}
          {hi > lo && (
            <text x={sx(hi) - 4} y={sy(hi) + 14} className="mf-tick" textAnchor="end">
              β = 1
            </text>
          )}
          <path d={line} fill="none" stroke={V4.fit} strokeWidth={2} />
          {rows.map((r, i) => {
            const a = after(r);
            const out = outsidePI(r);
            return (
              <circle
                key={r.date}
                cx={sx(r.x[xKey])}
                cy={sy(r.y)}
                r={hover === i ? mk.dotR + 2 : mk.dotR + 0.5}
                fill={a ? 'var(--chart-4)' : V4.observedStroke}
                stroke={out ? V4.copper : a ? V4.fit : V4.surface}
                strokeWidth={out ? 1.6 : 1}
                opacity={mk.dotOpacity}
                style={{ cursor: 'pointer' }}
                tabIndex={0}
                role="button"
                aria-label={`${formatDay(r.date, false)}: ${xName} ${fmtMove(r.x[xKey], ux)}, ${p.spec.y} ${fmtMove(r.y, uy)}`}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                onClick={() => onPick(r)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onPick(r);
                  }
                }}
              />
            );
          })}
          {labels.map((l) => (
            <text key={l.key} x={l.tx} y={l.ty} className="mf-out-label" textAnchor={l.anchor}>
              {l.text}
            </text>
          ))}
          {hv && (
            <g pointerEvents="none">
              {(() => {
                const text = `${formatDay(hv.date, false)} · ${fmtMove(hv.x[xKey], ux)} → ${fmtMove(hv.y, uy)}`;
                const tw = textWidth(text) + 14;
                const cx = Math.min(w - M.r - tw, Math.max(M.l, sx(hv.x[xKey]) - tw / 2));
                const cy = Math.max(M.t, sy(hv.y) - 30);
                return (
                  <>
                    <rect x={cx} y={cy} width={tw} height={20} rx={4} className="mf-cross-tag" />
                    <text x={cx + 7} y={cy + 14} className="mf-cross-text">
                      {text}
                    </text>
                  </>
                );
              })()}
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

/** The model settings in a popover under their button; Escape or a click outside closes it. */
function Popover({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="mw-pop-wrap" ref={ref}>
      <button type="button" className="action-button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        {label}
      </button>
      {open && (
        <div className="mw-pop" id={id} role="dialog" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  );
}

/** One weekend's values, sources and cleaning steps, in a drawer from the right. */
function WeekDrawer({ row, p, result, u, brk, unitWord, onClose }: { row: ModelRow; p: ModelPayload; result: StudyResult; u: ReturnType<typeof modelUnits>; brk: { date: string; p: number | null } | null; unitWord: [string, string]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const terms = p.spec.terms.filter((t) => t.role === 'regressor' || !t.role);
  const after = brk ? Date.parse(row.date) >= Date.parse(brk.date) : null;
  const steps = result.provenance.flatMap((pv) => (pv.cleaning ?? []).map((c) => ({ pv, c })));
  return (
    <div className="mw-drawer-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="mw-drawer" role="dialog" aria-modal="true" aria-label={`${unitWord[0]} of ${formatDay(row.date, false)}`} tabIndex={-1} ref={ref}>
        <header>
          <div>
            <span className="eyebrow">{unitWord[0]}</span>
            <h2>{formatDay(row.date, false)}</h2>
          </div>
          <button type="button" className="mw-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <table className="mw-kv">
          <tbody>
            {terms.map((t) => (
              <tr key={t.id}>
                <th>{termLabel(t.label)}</th>
                <td>{fmtMove(row.x[t.id], u.x(t.id))}</td>
              </tr>
            ))}
            <tr>
              <th>{p.spec.y}</th>
              <td>{fmtMove(row.y, u.y)}</td>
            </tr>
            <tr>
              <th>Fitted</th>
              <td>{fmtMove(row.fitted, u.y)}</td>
            </tr>
            <tr>
              <th>95% prediction interval</th>
              <td>
                {fmtMove(row.piLow, u.y)} to {fmtMove(row.piHigh, u.y)} {outsidePI(row) && <span className="pill pill-warn pill-sm">outside</span>}
              </td>
            </tr>
            <tr>
              <th>Standardized miss</th>
              <td>{row.stdResid != null ? `${signed(row.stdResid, 2)}σ` : '—'}</td>
            </tr>
            <tr>
              <th>Rolling β</th>
              <td>{row.rollingBeta != null ? `${signed(row.rollingBeta, 2)} [${signed(row.rollingLow, 2)}, ${signed(row.rollingHigh, 2)}]` : 'not yet: needs a full window'}</td>
            </tr>
            {row.regime && (
              <tr>
                <th>Market regime</th>
                <td>{row.regime}</td>
              </tr>
            )}
            {after != null && (
              <tr>
                <th>Detected break</th>
                <td>{after ? `after ${formatDay(brk!.date, false)}` : `before ${formatDay(brk!.date, false)}`}</td>
              </tr>
            )}
          </tbody>
        </table>
        <h3>Provenance</h3>
        <ul className="mw-prov">
          {result.provenance.map((pv, i) => (
            <li key={i}>
              <b>{SOURCE_LABEL[pv.source] ?? pv.source}</b> · {feedLabel(pv)}
              <span className="dim">
                {' '}
                · data as of {formatDay(pv.asOf, false)} · fetched {formatDay(pv.fetchedAt, false)} {formatClock(pv.fetchedAt)}
                {pv.sample ? ' · sample' : ''}
              </span>
            </li>
          ))}
        </ul>
        <h3>Cleaning steps</h3>
        {steps.length ? (
          <ul className="mw-prov">
            {steps.map(({ c }, i) => (
              <li key={i}>
                <b>{c.kind.replace(/_/g, ' ')}</b>
                {c.count != null && ` · ${c.count} rows`}
                <span className="dim"> · {plainIds(c.detail)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="dim">No cleaning step was recorded for these feeds.</p>
        )}
      </aside>
    </div>
  );
}

/** Run history from the research ledger, with verdicts; tick two runs to compare them side by side. */
function Experiments({ workspaceId, studyName, instrumentName: inst }: { workspaceId: string; studyName: (id: string) => string; instrumentName: (id: string) => string }) {
  const instrumentName = (id: string) => DERIVED_NAMES[id] ?? inst(id);
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; runs: LedgerRun[]; tests: number }>({ status: 'loading' });
  const [sel, setSel] = useState<number[]>([]);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let alive = true;
    api
      .ledger(workspaceId)
      .then((r) => alive && setState({ status: 'ok', runs: [...r.runs].sort((a, b) => b.timestamp.localeCompare(a.timestamp)), tests: r.testCount }))
      .catch((e: unknown) => alive && setState({ status: 'error', error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [workspaceId]);
  if (state.status === 'loading') return <p className="dim">Loading the run history…</p>;
  if (state.status === 'error') return <p className="dim">The run history did not load: {state.error}</p>;
  if (!state.runs.length) return <p className="dim">No runs are recorded for this workspace yet.</p>;
  const shown = all ? state.runs : state.runs.slice(0, 12);
  const pair = sel.map((id) => state.runs.find((r) => r.id === id)).filter((r): r is LedgerRun => !!r);
  const toggle = (id: number) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id].slice(-2)));
  return (
    <div className="mw-exp">
      <p className="dim small">
        {state.runs.length} recorded runs · {state.tests} distinct tests in this workspace. Tick two runs to compare them.
      </p>
      <table className="mw-exp-table">
        <colgroup>
          <col style={{ width: 36 }} />
          <col style={{ width: 150 }} />
          <col style={{ width: 200 }} />
          <col />
          <col style={{ width: 90 }} />
          <col style={{ width: 110 }} />
          <col style={{ width: 150 }} />
        </colgroup>
        <thead>
          <tr>
            <th aria-label="Compare" />
            <th>Time</th>
            <th>Study</th>
            <th>Parameters</th>
            <th className="n">Raw p</th>
            <th className="n">Workspace q</th>
            <th>Verdict</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id} className={sel.includes(r.id) ? 'is-selected' : undefined}>
              <td>
                <input type="checkbox" checked={sel.includes(r.id)} onChange={() => toggle(r.id)} aria-label={`Compare run ${r.id}`} />
              </td>
              <td>
                {formatDay(r.timestamp, false)} {formatClock(r.timestamp)}
              </td>
              <td>{studyName(r.studyId)}</td>
              <td className="mw-params">{paramWords(r.params, instrumentName)}</td>
              <td className="n mono">{r.p != null ? fmtP(r.p) : '—'}</td>
              <td className="n mono">{r.workspaceQ != null ? fmtQ(r.workspaceQ) : '—'}</td>
              <td>{verdictPill(r.verdict ?? undefined, ' pill-sm') ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {state.runs.length > 12 && (
        <button type="button" className="wb-link" onClick={() => setAll((a) => !a)}>
          {all ? 'Show the latest 12' : `Show all ${state.runs.length}`}
        </button>
      )}
      {pair.length === 2 && <Compare a={pair[0]} b={pair[1]} studyName={studyName} instrumentName={instrumentName} />}
    </div>
  );
}

function Compare({ a, b, studyName, instrumentName }: { a: LedgerRun; b: LedgerRun; studyName: (id: string) => string; instrumentName: (id: string) => string }) {
  const rows: [string, string, string][] = [
    ['Study', studyName(a.studyId), studyName(b.studyId)],
    ['Time', `${formatDay(a.timestamp, false)} ${formatClock(a.timestamp)}`, `${formatDay(b.timestamp, false)} ${formatClock(b.timestamp)}`],
    ['Statistic', a.statistic ?? '—', b.statistic ?? '—'],
    ['Raw p', a.p != null ? fmtP(a.p) : '—', b.p != null ? fmtP(b.p) : '—'],
    ['Workspace q', a.workspaceQ != null ? fmtQ(a.workspaceQ) : '—', b.workspaceQ != null ? fmtQ(b.workspaceQ) : '—'],
    ['Same data', a.dataHash === b.dataHash ? 'yes' : 'no', ''],
    ['Same code', a.codeVersion === b.codeVersion ? 'yes' : 'no', ''],
    ['Parameters', paramWords(a.params, instrumentName), paramWords(b.params, instrumentName)],
  ];
  return (
    <div className="mw-compare">
      <h3>Comparing two runs</h3>
      <table className="mw-kv mw-compare-table">
        <thead>
          <tr>
            <th />
            <th>Run {a.id}</th>
            <th>Run {b.id}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>Verdict</th>
            <td>{verdictPill(a.verdict ?? undefined, ' pill-sm') ?? '—'}</td>
            <td>{verdictPill(b.verdict ?? undefined, ' pill-sm') ?? '—'}</td>
          </tr>
          {rows.map(([k, x, y]) => (
            <tr key={k} className={y && x !== y ? 'is-diff' : undefined}>
              <th>{k}</th>
              <td>{x}</td>
              <td>{y || (k.startsWith('Same') ? '' : '—')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Where each number came from: every feed behind the results, their reproducibility keys and the recent calls. */
function ProvenancePanel({ results, studyName }: { results: StudyResult[]; studyName: (id: string) => string }) {
  return (
    <div className="mw-provpanel">
      {results.map((r) => (
        <div key={r.studyId} className="mw-prov-block">
          <h3>{studyName(r.studyId)}</h3>
          <table className="mw-kv">
            <thead>
              <tr>
                <th>Source</th>
                <th>Feed</th>
                <th>Data as of</th>
                <th>Fetched</th>
                <th>Cleaning</th>
              </tr>
            </thead>
            <tbody>
              {r.provenance.map((pv: Provenance, i) => (
                <tr key={i}>
                  <td>{SOURCE_LABEL[pv.source] ?? pv.source}</td>
                  <td>{feedLabel(pv)}</td>
                  <td className="mono">{formatDay(pv.asOf, false)}</td>
                  <td className="mono">
                    {formatDay(pv.fetchedAt, false)} {formatClock(pv.fetchedAt)}
                  </td>
                  <td>{(pv.cleaning ?? []).length ? `${pv.cleaning!.length} step${pv.cleaning!.length === 1 ? '' : 's'}` : 'none'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ReproKey result={r} />
        </div>
      ))}
      <div className="mw-prov-block">
        <h3>Recent data calls</h3>
        <ApiCallsInline />
      </div>
    </div>
  );
}
