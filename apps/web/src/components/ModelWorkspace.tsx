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
import { modelSourceSeries } from '@/lib/macroStudies';
import { fmtNum, fmtP, verdictInfo } from '@/lib/format';
import { ALPHA, DERIVED_NAMES, fmtQ, plainIds } from '@/lib/ledger';
import { paramSummary, paramText } from '@/lib/params';
import { ParamSummary } from './ParamSummary';
import { diagnostic, firstRegressor, fmtMove, outsideBand, outsidePI, signed, termLabel, type ModelRow, type Unit } from '@/lib/modelFit';
import { feedLabel, SOURCE_LABEL, plainError } from '@/lib/provenance';
import { formatClock, formatDay } from '@/lib/time';
import { V4 } from '@/lib/theme';
import { modelUnits } from '@/lib/units';
import type { WeekendContrast } from '@/lib/weekend';
import { breakTests, influenceOf, sampleWords } from '@/lib/weekendDiag';
import { ApiCallsInline } from './ApiCallsPanel';
import { CleaningLog } from './BottomPanel';
import { bulkRange, CoefficientsTable, ComparisonTable, DataTable, DiagnosticRow, DiagnosticsTable, FitSummary, Panes } from './ModelFitView';
import { verdictPill } from './ModelPage';
import { CoefficientPlot, LagCard, MacroAnswerCard, MacroSeries, modelBreak } from './MacroAnswer';
import { ReproKey } from './ReproKey';
import type { RegimeFit } from './Companions';

import { CorrHeatmap } from './CorrHeatmap';
import { Term, Terms } from './Term';
import { AssumptionWarnings, ReleaseStudy, StationarityTable, VolatilityCards } from './MacroStudies';
import { EventToggles, useEventToggles, useMacroEvents } from './EventMarkers';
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

type Tab = 'Diagnostics' | 'Volatility' | 'Experiments' | 'Data & cleaning' | 'Provenance';
const TABS: Tab[] = ['Diagnostics', 'Experiments', 'Data & cleaning', 'Provenance'];

export interface ModelWorkspaceProps {
  /** "<study name> · <selected asset>" (or outcome), one line. */
  title: string;
  /** The asset (Weekend gap) or outcome picker, first in the top row. */
  asset: ReactNode;
  /** The newest data time behind the result, from its provenance. */
  asOf: string | null;
  /** The model settings, opened from the "⋯" menu. */
  settings: ReactNode;
  /** Backtest and Share as Blink, before Run model. */
  actions: ReactNode;
  /** The Python that reproduces this fit, for "Copy as Python". */
  python?: string;
  /** The outcome's display name, for "Tracks <outcome>". */
  outcome: string;
  /** How the outcome is measured, in the API's words (the Monday-open note), shown on the formula. */
  outcomeNote?: string | null;
  /** Custom terms the request sent, so the formula line can say what each named term computes. */
  customTerms?: readonly { id: string; label: string; formula: string }[];
  hypothesis: string;
  onHypothesis: (text: string) => void;
  /** The text on screen is the one sent with the latest run (so the ledger has it). */
  hypothesisSaved?: boolean;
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
  /** Macro liquidity: the answer per driver, the coefficient plot, the lag test and the API's regime spans. */
  macro?: {
    /** The outcome and regressor instrument ids, for the correlation matrix. */
    seriesIds: string[];
    regimes: readonly { from: string; to: string; state: string }[];
    regimesMethod: string | null;
    granger: StudyResult | null | 'loading' | 'error';
    xName: string;
    yName: string;
  };
}

export function ModelWorkspace(props: ModelWorkspaceProps) {
  const { result, gap, contrast } = props;
  const p = result?.payload.kind === 'model' ? (result.payload as ModelPayload) : null;
  const u = useMemo(() => modelUnits(result), [result]);
  const [tab, setTab] = useState<Tab>('Diagnostics');
  const [picked, setPicked] = useState<ModelRow | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Macro releases: on by default on the macro panes, off on the denser weekend panes.
  const events = useMacroEvents();
  const [evOn, evToggle] = useEventToggles(!!props.macro);
  const tabsRef = useRef<HTMLElement>(null);
  const macro = props.macro;
  const weekendSeries = useMemo(() => modelSourceSeries(result), [result]);
  const mb = macro && p && result ? modelBreak(result, p) : null;
  const brk = macro ? (mb?.date ? { date: mb.date, p: mb.p } : null) : breakOf(gap);
  const reg = p ? firstRegressor(p) : null;
  const influential = useMemo(() => influenceOf(gap)?.flagged ?? [], [gap]);
  const [fullRange, setFullRange] = useState(false);
  const rangeToggle = (
    <label className="mw-range">
      <input name="fullRange" type="checkbox" checked={fullRange} onChange={(e) => setFullRange(e.target.checked)} /> Show full range
    </label>
  );

  return (
    <div className="mw">
      <header className="mw-head">
        <div className="mw-row">
          <div className="mw-asset">{props.asset}</div>
          {props.asOf && (
            <span className="mw-asof" title={props.asOf}>
              Data as of {formatDay(props.asOf, false)} {formatClock(props.asOf)}
            </span>
          )}
          <span className="mw-spacer" />
          {props.actions}
          <button type="button" className="btn-primary mw-run" onClick={props.onRun} disabled={props.running}>
            {props.running ? 'Running…' : 'Run model'}
          </button>
          <MoreMenu
            python={props.python}
            onSettings={() => setSettingsOpen(true)}
            onCompare={() => {
              setTab('Experiments');
              tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          />
          {settingsOpen && (
            <Panel label="Model settings" onClose={() => setSettingsOpen(false)}>
              {props.settings}
            </Panel>
          )}
        </div>
        <h1 className="mw-h1">{props.title}</h1>
        {p && <Formula p={p} unitWord={props.unitWord} note={props.outcomeNote ?? null} custom={props.customTerms} />}
        <Hypothesis value={props.hypothesis} onChange={props.onHypothesis} saved={props.hypothesisSaved ?? true} />
      </header>

      {props.banner}

      {props.state ?? (p && result ? (
        <>
          {macro ? (
            <>
              <MacroAnswerCard result={result} p={p} unitWord={props.unitWord} />
              <AssumptionWarnings result={result} nameOf={props.instrumentName} />
              <div className="mw-evidence mw-evidence-macro">
                <div className="mw-col">
                  <section className="card" aria-label="Coefficients">
                    <div className="mw-card-head">
                      <h2>Coefficients</h2>
                      <span className="dim">estimate with 95% interval · zero line</span>
                    </div>
                    <CoefficientPlot result={result} p={p} />
                  </section>
                  <section className="card" aria-label="Lags">
                    <div className="mw-card-head">
                      <h2>Lags</h2>
                      <span className="dim">{macro.xName} → {macro.yName}</span>
                    </div>
                    <LagCard granger={macro.granger} xName={macro.xName} yName={macro.yName} />
                  </section>
                  <section className="card hm-card" aria-label="Correlations">
                    <CorrHeatmap
                      title="Correlations"
                      ids={macro.seriesIds}
                      nameOf={props.instrumentName}
                      range={result.range}
                      workspaceId={props.workspaceId}
                    />
                  </section>
                </div>
                <section className="card mw-time" aria-label="Time series">
                  <div className="mw-card-head">
                    <h2>Over time</h2>
                    <span className="dim">
                      one pane per unit · shared crosshair{macro.regimes.length ? ` · shaded: stressed ${macro.regimesMethod ? `(${macro.regimesMethod})` : 'regime'}` : ''}
                    </span>
                    {rangeToggle}
                    <button type="button" className="wb-link mw-more" onClick={props.onCharts}>
                      Charts and tests →
                    </button>
                  </div>
                  <EventToggles on={evOn} toggle={evToggle} />
                  <Panes p={p} u={u} linked title={`${p.spec.y} over time`} compact breakAt={brk} fullRange={fullRange} regimeStates={macro.regimes} separateOutcome onPick={setPicked} events={events} eventsOn={evOn} />
                </section>
              </div>
              {typeof result.params.y === 'string' && <ReleaseStudy asset={result.params.y} name={macro.yName} workspaceId={props.workspaceId} />}
            </>
          ) : (
          <>
          <AnswerCard result={result} p={p} gap={gap} contrast={contrast} outcome={props.outcome} unitWord={props.unitWord} />
          <AssumptionWarnings result={result} nameOf={props.instrumentName} />
          <AssumptionWarnings result={gap} nameOf={props.instrumentName} />
          <div className="mw-evidence">
            <section className="card mw-scatter" aria-label="Pass-through scatter">
              <div className="mw-card-head">
                <h2>Pass-through</h2>
                <span className="dim">each {props.unitWord[0]} · fit with 95% prediction band</span>
                {rangeToggle}
              </div>
              {reg && <Scatter p={p} xKey={reg.id} xName={termLabel(reg.label)} ux={u.x(reg.id)} uy={u.y} brk={brk} influential={influential} fullRange={fullRange} onPick={setPicked} />}
            </section>
            <section className="card mw-time" aria-label="Time series">
              <div className="mw-card-head">
                <h2>Over time</h2>
                <span className="dim">one time axis · shared crosshair · click a {props.unitWord[0]} for its values</span>
                <button type="button" className="wb-link mw-more" onClick={props.onCharts}>
                  Charts and tests →
                </button>
              </div>
              <EventToggles on={evOn} toggle={evToggle} />
              <Panes p={p} u={u} linked title={`${p.spec.y} over time`} fits={props.fits} compact breakAt={brk} influential={influential} fullRange={fullRange} onPick={setPicked} events={events} eventsOn={evOn} />
            </section>
          </div>
          </>
          )}

          <section className="card mw-tabs" aria-label="Model details" ref={tabsRef}>
            <div className="tabs-v4" role="tablist" aria-label="Model details">
              {(macro ? (['Diagnostics', 'Volatility', ...TABS.slice(1)] as Tab[]) : TABS).map((t) => (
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
                      {macro && (
                        <>
                          <h3>
                            Do the series hold a level? <span className="dim small">one year of daily data</span>
                          </h3>
                          <StationarityTable ids={macro.seriesIds} nameOf={props.instrumentName} workspaceId={props.workspaceId} />
                        </>
                      )}
                      {!macro && weekendSeries.length > 0 && result && (
                        <>
                          <h3>
                            Do the series hold a level? <span className="dim small">every weekend in the model</span>
                          </h3>
                          <StationarityTable
                            ids={weekendSeries.map((x) => x.id)}
                            nameOf={(id) => weekendSeries.find((x) => x.id === id)?.label ?? id}
                            workspaceId={props.workspaceId}
                            weekly={result.range}
                          />
                        </>
                      )}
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
              {tab === 'Volatility' && macro && typeof result.params.y === 'string' && <VolatilityCards asset={result.params.y} name={macro.yName} workspaceId={props.workspaceId} />}
              {tab === 'Experiments' && <Experiments workspaceId={props.workspaceId} studyName={props.studyName} instrumentName={props.instrumentName} />}
              {tab === 'Data & cleaning' && (
                <div className="mw-data">
                  {macro && <MacroSeries result={result} />}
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

/** The model as a formula built from its spec (outcome ~ regressors), its estimator, sample size and date range. */
function Formula({
  p,
  unitWord,
  note,
  custom = [],
}: {
  p: ModelPayload;
  unitWord: [string, string];
  note: string | null;
  custom?: readonly { id: string; label: string; formula: string }[];
}) {
  const regs = p.spec.terms.filter((t) => t.role === 'regressor' || !t.role);
  // Only the custom terms this fit holds: a term added since stays out until the fit includes it.
  const defs = custom.filter((c) => regs.some((t) => t.id === c.id));
  const est = p.spec.estimator === 'HAC' ? `OLS with Newey–West errors${p.spec.hacLags ? ` (${p.spec.hacLags} lags)` : ''}` : 'OLS';
  const first = p.series[0]?.date;
  const last = p.series[p.series.length - 1]?.date;
  return (
    <>
      <p className="mw-formula-line">
        <code title={note ?? undefined}>
          {p.spec.y} ~ {regs.map((t) => termLabel(t.label)).join(' + ')}
        </code>
        <span>{est}</span>
        <span>
          {p.fit.n} {p.fit.n === 1 ? unitWord[0] : unitWord[1]}
        </span>
        {first && last && (
          <span>
            {formatDay(first)} – {formatDay(last)}
          </span>
        )}
      </p>
      {defs.length > 0 && (
        <p className="mw-formula-defs">
          {defs.map((c) => (
            <span key={c.id}>
              {termLabel(regs.find((t) => t.id === c.id)?.label ?? c.label)} = <code>{c.formula}</code>
            </span>
          ))}
        </p>
      )}
    </>
  );
}

/** "⋯": Model settings, Compare runs, Copy as Python. */
function MoreMenu({ python, onSettings, onCompare }: { python?: string; onSettings: () => void; onCompare: () => void }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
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
  const pick = (f: () => void) => () => {
    setOpen(false);
    f();
  };
  return (
    <div className="mw-pop-wrap" ref={ref}>
      <button type="button" className="action-button mw-more-btn" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        ⋯
      </button>
      {open && (
        <div className="mw-menu" id={id} role="menu" aria-label="More actions">
          <button type="button" role="menuitem" onClick={pick(onSettings)}>
            Model settings
          </button>
          <button type="button" role="menuitem" onClick={pick(onCompare)}>
            Compare runs
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!python}
            title={python ? 'Copy the Python that reproduces this fit' : 'The API returned no Python for this result'}
            onClick={() => {
              if (!python) return;
              void navigator.clipboard?.writeText(python).then(() => {
                setCopied(true);
                window.setTimeout(() => {
                  setCopied(false);
                  setOpen(false);
                }, 900);
              });
            }}
          >
            {copied ? 'Copied' : 'Copy as Python'}
          </button>
        </div>
      )}
    </div>
  );
}

/** The model settings in a panel under the top row; closes on Escape or a click outside. */
function Panel({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current && !ref.current.contains(t) && !t.closest('.mw-menu, [role=listbox], [role=option]')) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  return (
    <div className="mw-pop mw-settings" role="dialog" aria-label={label} tabIndex={-1} ref={ref}>
      <div className="mw-pop-head">
        <h2>{label}</h2>
        <button type="button" className="wb-link" onClick={onClose}>
          Close
        </button>
      </div>
      {children}
    </div>
  );
}

/** The benchmark the forecasts are tested against, in the API's words (its evidence note, else the statistic name). */
function benchmarkOf(note: EvidenceNote | null, c: WeekendContrast | null): string | null {
  const m = note?.measure?.match(/\bvers(?:us|\.)\s+(?:the\s+)?(.+)$/i);
  if (m) return m[1].trim();
  const n = c?.names.gain?.match(/\bover\s+(.+)$/i);
  return n ? n[1].trim() : null;
}

const yesNo = (v: boolean | null) => (v == null ? <span className="mw-pill-nt">not tested</span> : <span className={v ? 'mw-yes' : 'mw-no'}>{v ? 'yes' : 'no'}</span>);
const ci = (lo: number | null | undefined, hi: number | null | undefined, d = 2) => (lo != null && hi != null ? `[${signed(lo, d)}, ${signed(hi, d)}]` : '');

/** The verdict's colour on the card: green when significant, amber when conditional or unstable, muted red otherwise. */
export function verdictTone(v: StudyResult['verdict'] | null | undefined): 'pos' | 'warn' | 'neg' {
  const t = verdictInfo(v)?.tone;
  return t === 'pos' ? 'pos' : t === 'warn' ? 'warn' : 'neg';
}

/** A placebo p at its floor, 1/(shifts + 1), is a bound, not an estimate: "≤ 0.013". */
function placeboP(pv: number | null | undefined, shifts: number): { text: string; tip?: string } {
  if (pv == null || !Number.isFinite(pv)) return { text: '—' };
  if (shifts > 0 && Math.abs(pv - 1 / (shifts + 1)) < 1e-9) return { text: `≤ ${fmtP(pv)}`, tip: `smallest possible with ${shifts} shifted timings` };
  return { text: fmtP(pv) };
}

/** The evidence note without sentences that point at a check the page does not show. */
export function noteText(note: EvidenceNote, checkShown: boolean): string {
  if (checkShown) return note.text;
  return note.text
    .split(/(?<=\.)\s+/)
    .filter((x) => !/\bcheck shown\b/i.test(x))
    .join(' ');
}

export function Stats({ rows }: { rows: [ReactNode, ReactNode, string?][] }) {
  return (
    <dl className="mw-stats">
      {rows.map(([k, v, tip], i) => (
        <div key={i} className="mw-stat">
          <dt>{typeof k === 'string' ? <Terms text={k} /> : k}</dt>
          <dd title={tip}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The answer: the verdict as the card's anchor, the result lines, the two questions with their key number large,
 * then stability and what would change the verdict. Only the verdict, the yes/no pills and the stability icon carry
 * colour. */
function AnswerCard({ result, p, gap, contrast, outcome, unitWord }: { result: StudyResult; p: ModelPayload; gap: StudyResult | null; contrast: WeekendContrast | null; outcome: string; unitWord: [string, string] }) {
  const [more, setMore] = useState(false);
  const reg = firstRegressor(p);
  const c = p.coefficients.find((k) => k.term === reg?.id);
  const q = num(result.params?.workspaceQ);
  const tests = num(result.params?.workspaceTestCount);
  const placebo = diagnostic(p, 'placebo');
  const plc = placeboP(placebo?.p ?? p.placebo.p, p.placebo.shuffled.length);
  const note = evidenceOf(gap) ?? evidenceOf(result);
  const brk = breakOf(gap);
  const tests2 = breakTests(gap);
  const vb = tests2.find((t) => t.usedForVerdict) ?? null;
  const sens = tests2.filter((t) => !t.usedForVerdict);
  const infl = influenceOf(gap);
  const verdict = gap?.verdict ?? result.verdict;
  const vi = verdictInfo(verdict);
  const tracks = c ? c.p < ALPHA && (q == null || q < ALPHA) : null;
  const bench = benchmarkOf(note, contrast) ?? 'the benchmark';
  const gain = contrast?.gain ?? null;
  const beats = contrast?.edge == null ? null : contrast.edge === 'some';
  const unitTip = note?.unit ? `in ${note.unit}` : undefined;
  const check = note?.closestCheck ?? null;
  const short = note ? noteText(note, false) : '';
  const long = note ? noteText(note, more && !!check) : '';
  const hasMore = (!!note && (!!check || note.additionalObservations != null || note.sampleSize != null || long !== short)) || sens.length > 0;
  return (
    <section className={`card mw-answer tone-${verdictTone(verdict)}`} aria-label="Answer">
      <div className="mw-ans-top">
        {vi && <p className="mw-verdict">{vi.label}</p>}
        <ul className="mw-ans-lines">
          <li>
            Tracks {outcome}: {yesNo(tracks)}
            {c && (
              <>
                {' '}
                · β {signed(c.estimate, 2)} {ci(c.ciLow, c.ciHigh)}
              </>
            )}
            {q != null && <> · q {fmtQ(q)}</>}
          </li>
          {gain && (
            <li>
              Beats {bench}: {yesNo(beats)} · p {fmtP(gain.p)}
              {contrast?.heldOut != null && (
                <>
                  {' '}
                  on {contrast.heldOut} held-out {unitWord[1]}
                </>
              )}
            </li>
          )}
        </ul>
      </div>
      <div className="mw-ans-cols">
        <div>
          <h3>Does it track {outcome}?</h3>
          {c ? (
            <>
              <p className="mw-key">
                <span className="mw-key-k">
                  <Term k="beta">β</Term>
                </span>{' '}
                {signed(c.estimate, 2)}
              </p>
              <p className="mw-key-ci">95% interval {ci(c.ciLow, c.ciHigh)}</p>
              <Stats
                rows={[
                  [<Term key="se" k="se">SE</Term>, fmtNum(c.se, 3), 'standard error'],
                  [<Term key="p" k="p">p</Term>, fmtP(c.p)],
                  [<Term key="q" k="q">q</Term>, <>{q != null ? fmtQ(q) : '—'}</>, tests != null ? `p corrected for the ${tests} tests in this workspace` : undefined],
                  [<Term key="placebo" k="placebo">placebo p</Term>, plc.text, plc.tip ?? `real fit ${fmtNum(p.placebo.observed, 2)} against ${p.placebo.shuffled.length} shifted timings`],
                ]}
              />
            </>
          ) : (
            <p className="dim">The fit returned no coefficient for the driver.</p>
          )}
        </div>
        <div>
          <h3>Does it beat {bench}?</h3>
          {gain ? (
            <>
              <p className="mw-key" title={[note?.measure, unitTip].filter(Boolean).join(', ') || undefined}>
                <span className="mw-key-k">forecast gain</span> {signed(gain.value, 2)}
              </p>
              <p className="mw-key-ci">95% interval {gain.ci ? ci(gain.ci[0], gain.ci[1]) : '—'}</p>
              <Stats
                rows={[
                  ['p', fmtP(gain.p)],
                  [`held-out ${unitWord[1]}`, contrast?.heldOut != null ? String(contrast.heldOut) : '—'],
                ]}
              />
            </>
          ) : (
            <p className="dim">{gap ? 'The out-of-sample test returned no forecast gain.' : 'Not tested for this model.'}</p>
          )}
        </div>
      </div>
      {(brk || note || (infl && infl.flagged.length > 0)) && (
        <div className="mw-ans-foot">
          {infl && infl.flagged.length > 0 && infl.primary && (
            <p className="mw-ans-line">
              <WarnIcon />
              <span>
                <b>Depends on {infl.flagged.length === 1 ? 'one weekend' : `${infl.flagged.length} weekends`}:</b> β {fmtNum(infl.primary.beta, 2)} with {infl.flagged.length === 1 ? 'it' : 'them'}
                {infl.without.map((w) => (
                  <span key={w.date}>
                    , {fmtNum(w.beta, 2)} without {formatDay(w.date, false)}
                  </span>
                ))}
                {infl.robust && <span title={infl.robust.methodName}>
                    {' '}
                    (<Term k="huber">robust fit</Term> {fmtNum(infl.robust.beta, 2)})
                  </span>}
              </span>
            </p>
          )}
          {brk && (
            <p className="mw-ans-line">
              <WarnIcon />
              <span>
                <b>Unstable:</b> the relationship changed on {formatDay((vb ?? brk).date, false)}
                {(vb?.p ?? brk.p) != null && (
                  <>
                    {' '}
                    ({vb ? `${vb.methodName}, ` : 'break test '}p {fmtP((vb?.p ?? brk.p)!)})
                  </>
                )}
              </span>
            </p>
          )}
          {more && sens.length > 0 && (
            <p className="mw-ans-sens">
              {sens.map((t) => (
                <span key={t.sample + t.date}>
                  Sensitivity, {sampleWords(t.sample)}
                  {t.n != null ? ` (${t.n} ${unitWord[1]})` : ''}: break {formatDay(t.date, false)}, p {t.p != null ? fmtP(t.p) : '—'}.{' '}
                </span>
              ))}
            </p>
          )}
          {note ? (
            <div className={`mw-ans-change${more ? ' open' : ''}`}>
              <span className="mw-ans-k">What would change the verdict</span>
              <span className="mw-ans-text">{more ? long : short}</span>
              {more && (
                <span className="mw-ans-more">
                  {check && (
                    <span>
                      {check.label}: {fmtNum(check.value, 3)}, needs {check.direction === 'at_least' ? 'at least' : 'at most'} {fmtNum(check.threshold, 3)}.
                    </span>
                  )}
                  {note.additionalObservations != null && <span> More data needed: {String(note.additionalObservations)}.</span>}
                  {note.sampleSize != null && (
                    <span>
                      {' '}
                      Based on {note.sampleSize} {unitWord[1]}.
                    </span>
                  )}
                </span>
              )}
              {hasMore && (
                <button type="button" className="wb-link" aria-expanded={more} onClick={() => setMore((m) => !m)}>
                  {more ? 'Less' : 'More'}
                </button>
              )}
            </div>
          ) : (
            sens.length > 0 && (
              <button type="button" className="wb-link mw-ans-morebtn" aria-expanded={more} onClick={() => setMore((m) => !m)}>
                {more ? 'Less' : 'More'}
              </button>
            )
          )}
        </div>
      )}
    </section>
  );
}

export function WarnIcon() {
  return (
    <svg className="mw-warn-icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.8 15 14H1L8 1.8Z" fill="currentColor" opacity="0.18" />
      <path d="M8 1.8 15 14H1L8 1.8Z M8 6v3.6 M8 11.6v.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** "+ Add hypothesis", which opens an input in place; once written, the text in italics with an edit button. */
function Hypothesis({ value, onChange, saved }: { value: string; onChange: (t: string) => void; saved: boolean }) {
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);
  if (editing)
    return (
      <label className="mw-hyp">
        <span className="sr-only">Hypothesis</span>
        <input name="hypothesis"
          ref={input}
          type="text"
          value={value}
          placeholder="Write your hypothesis…"
          maxLength={500}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && setEditing(false)}
        />
        <span className="mw-hyp-note">saved with the next run</span>
      </label>
    );
  if (!value.trim())
    return (
      <div className="mw-hyp">
        <button type="button" className="quiet-button mw-hyp-add" onClick={() => setEditing(true)}>
          + Add hypothesis
        </button>
      </div>
    );
  return (
    <div className="mw-hyp">
      <p className="mw-hyp-text">
        <span className="sr-only">Hypothesis: </span>
        {value}
      </p>
      <button type="button" className="mw-hyp-edit" aria-label="Edit hypothesis" title="Edit hypothesis" onClick={() => setEditing(true)}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10.5 2.5l3 3L6 13H3v-3l7.5-7.5Z" />
        </svg>
      </button>
      {!saved && <span className="mw-hyp-note">Run model to save it with the run</span>}
    </div>
  );
}

/** The pass-through scatter: every row, the fit with its 95% prediction band, the β = 1 line, and the rows after the
 * detected break shaded. At most six rows are labelled: the largest misses outside ±2σ. */
function Scatter({ p, xKey, xName, ux, uy, brk, influential = [], fullRange = false, onPick }: { p: ModelPayload; xKey: string; xName: string; ux: Unit; uy: Unit; brk: { date: string; p: number | null } | null; influential?: string[]; fullRange?: boolean; onPick: (r: ModelRow) => void }) {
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
  // Scaled to the bulk (1st–99th percentile of each axis) unless "Show full range" is on; points beyond it sit at the
  // edge with a marker and their date.
  const xs = rows.map((r) => r.x[xKey]);
  const yv = rows.map((r) => r.y);
  const bx = fullRange ? null : bulkRange(xs);
  const by = fullRange ? null : bulkRange(yv);
  const inX = (v: number) => !bx || (v >= bx[0] && v <= bx[1]);
  const inY = (v: number) => !by || (v >= by[0] && v <= by[1]);
  const dx = ext(xs.filter(inX));
  const dy = ext(fullRange ? rows.flatMap((r) => [r.y, r.piLow, r.piHigh]) : [...yv.filter(inY), ...rows.filter((r) => inX(r.x[xKey])).map((r) => r.fitted)]);
  const clampTo = (v: number, [a, b]: [number, number]) => Math.min(b, Math.max(a, v));
  const sx = (v: number) => M.l + ((clampTo(v, dx) - dx[0]) / (dx[1] - dx[0])) * (w - M.l - M.r);
  const sy = (v: number) => H - M.b - ((clampTo(v, dy) - dy[0]) / (dy[1] - dy[0])) * (H - M.t - M.b);
  const clipped = (r: ModelRow) => r.x[xKey] < dx[0] || r.x[xKey] > dx[1] || r.y < dy[0] || r.y > dy[1];
  const clipId = useId();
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
          [
            ...rows.flatMap((r, i) => (clipped(r) || influential.includes(r.date.slice(0, 10)) ? [i] : [])),
            ...largestOutliers(rows, (r) => r.stdResid, outsideBand, 6),
          ]
            .filter((i, k, a) => a.indexOf(i) === k)
            .slice(0, 6)
            .map((i) => {
            const r = rows[i];
            const text = influential.includes(r.date.slice(0, 10)) ? `${formatDay(r.date, false)} · influential` : clipped(r) ? `${formatDay(r.date, false)} · ${fmtMove(r.y, uy, 0)}` : formatDay(r.date, false);
            const tw = textWidth(text);
            const cx = sx(r.x[xKey]);
            const right = cx + 7 + tw <= w - M.r;
            const ty = sy(r.y) + 4;
            return { key: i, x: right ? cx + 7 : cx - 7 - tw, y: ty - 10, w: tw, h: 12, text, tx: right ? cx + 7 : cx - 7, ty, anchor: (right ? 'start' : 'end') as 'start' | 'end' };
          }),
        ).slice(0, 6)
      : [];
  const hv = hover != null ? rows[hover] : null;
  const isInfl = (r: ModelRow) => influential.includes(r.date.slice(0, 10));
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
        {influential.length > 0 && (
          <span>
            <i className="mw-dot mw-dot-infl" /> <Term k="cooks">influential</Term>
          </span>
        )}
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
        <svg width={w} height={H} role="group" aria-label={`${p.spec.y} against ${xName}, ${rows.length} points. Select a point for its values.`}>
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
          <defs>
            <clipPath id={clipId}>
              <rect x={M.l} y={M.t} width={Math.max(0, w - M.l - M.r)} height={H - M.t - M.b} />
            </clipPath>
          </defs>
          <path d={band} fill={V4.band} clipPath={`url(#${clipId})`} />
          {hi > lo && <line x1={sx(lo)} y1={sy(lo)} x2={sx(hi)} y2={sy(hi)} stroke={V4.axis} strokeWidth={1.2} strokeDasharray="5 4" />}
          {hi > lo && (
            <text x={sx(hi) - 4} y={sy(hi) + 14} className="mf-tick" textAnchor="end">
              β = 1
            </text>
          )}
          <path d={line} fill="none" stroke={V4.fit} strokeWidth={2} clipPath={`url(#${clipId})`} />
          {rows.map((r, i) => {
            const a = after(r);
            const out = outsidePI(r);
            const cx = sx(r.x[xKey]);
            const cy = sy(r.y);
            const infl = isInfl(r);
            return (
              <g key={r.date}>
              {infl && <circle cx={cx} cy={cy} r={mk.dotR + 5} className="mw-infl-ring" />}
              {clipped(r) && (
                <path
                  className="mw-edge-mark"
                  d={(() => {
                    const ang = Math.atan2(r.y > dy[1] ? -1 : r.y < dy[0] ? 1 : 0, r.x[xKey] > dx[1] ? 1 : r.x[xKey] < dx[0] ? -1 : 0);
                    const tip = [cx + Math.cos(ang) * 9, cy + Math.sin(ang) * 9];
                    const l = [cx + Math.cos(ang + 2.5) * 5 + Math.cos(ang) * 3, cy + Math.sin(ang + 2.5) * 5 + Math.sin(ang) * 3];
                    const rr = [cx + Math.cos(ang - 2.5) * 5 + Math.cos(ang) * 3, cy + Math.sin(ang - 2.5) * 5 + Math.sin(ang) * 3];
                    return `M${tip[0]},${tip[1]}L${l[0]},${l[1]}L${rr[0]},${rr[1]}Z`;
                  })()}
                />
              )}
              <circle
                cx={cx}
                cy={cy}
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
              </g>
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

/** One weekend's values, sources and cleaning steps, in a drawer from the right. */
function WeekDrawer({ row, p, result, u, brk, unitWord, onClose }: { row: ModelRow; p: ModelPayload; result: StudyResult; u: ReturnType<typeof modelUnits>; brk: { date: string; p: number | null } | null; unitWord: [string, string]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // The opener can be a chart point (an SVG element) as well as a button.
    const a = document.activeElement;
    const opener = a instanceof HTMLElement || a instanceof SVGElement ? a : null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return closeRef.current();
      if (e.key !== 'Tab' || !ref.current) return;
      // A modal drawer keeps keyboard focus inside it until it closes.
      const f = [...ref.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, [tabindex="0"]')];
      if (f.length === 0) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, []);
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
              <th>
                Rolling <Term k="beta">β</Term>
              </th>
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
      .then((r) => alive && setState({ status: 'ok', runs: [...r.runs].sort((a, b) => b.timestamp.localeCompare(a.timestamp)), tests: r.correctionTestCount }))
      .catch((e: unknown) => alive && setState({ status: 'error', error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [workspaceId]);
  if (state.status === 'loading') return <p className="dim">Loading the run history…</p>;
  if (state.status === 'error') return <p className="dim">The run history did not load: <span title={state.error}>{plainError(state.error)}</span></p>;
  if (!state.runs.length) return <p className="dim">No runs are recorded for this workspace yet.</p>;
  const shown = all ? state.runs : state.runs.slice(0, 12);
  const pair = sel.map((id) => state.runs.find((r) => r.id === id)).filter((r): r is LedgerRun => !!r);
  const toggle = (id: number) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id].slice(-2)));
  return (
    <div className="mw-exp">
      <p className="dim small">
        {state.runs.length} recorded tests · {state.tests} in the correction family. Tick two runs to compare them.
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
            <th className="n">
              <Term k="p">Raw p</Term>
            </th>
            <th className="n">
              <Term k="q">Workspace q</Term>
            </th>
            <th>Verdict</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id} className={sel.includes(r.id) ? 'is-selected' : undefined}>
              <td>
                <input name="compareRun" type="checkbox" checked={sel.includes(r.id)} onChange={() => toggle(r.id)} aria-label={`Compare run ${r.id}`} />
              </td>
              <td>
                {formatDay(r.timestamp, false)} {formatClock(r.timestamp)}
              </td>
              <td>{studyName(r.studyId)}</td>
              <td className="mw-params">
                <ParamSummary studyId={r.studyId} params={r.params} nameOf={instrumentName} />
              </td>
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
  ];
  const pa = paramText(paramSummary(a.params, { nameOf: instrumentName }));
  const pb = paramText(paramSummary(b.params, { nameOf: instrumentName }));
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
          <tr className={pa !== pb ? 'is-diff' : undefined}>
            <th>Parameters</th>
            <td>
              <ParamSummary studyId={a.studyId} params={a.params} nameOf={instrumentName} limit={Infinity} />
            </td>
            <td>
              <ParamSummary studyId={b.studyId} params={b.params} nameOf={instrumentName} limit={Infinity} />
            </td>
          </tr>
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
