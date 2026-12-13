'use client';

// Workstation, v4 layout (docs/design/v4/Workstation.png, workstation-figma.png): the question as the page title,
// the model specification beside the headline answer, the observed relationship as linked panes with their
// companion charts, and the supporting detail in tabs below. Every number is the API's model_fit result.
import type { ModelPayload, StudyResult } from '@contracts';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import { cleaningLog } from '@/lib/bottomTabs';
import { fmtP, VERDICT } from '@/lib/format';
import { firstRegressor, signed } from '@/lib/modelFit';
import { formatClock, formatDay } from '@/lib/time';
import { modelUnits } from '@/lib/units';
import { ApiCallsInline } from './ApiCallsPanel';
import { ReproKey } from './ReproKey';
import { CleaningLog } from './BottomPanel';
import { CoefficientsTable, ComparisonTable, DataTable, DiagnosticRow, DiagnosticsTable, FitSummary } from './ModelFitView';

export function verdictPill(v: StudyResult['verdict'], extra = '') {
  const x = v ? VERDICT[v] : null;
  if (!x) return null;
  return <span className={`pill ${x.tone === 'pos' ? 'pill-sig' : x.tone === 'warn' ? 'pill-warn' : x.tone === 'neg' ? 'pill-neg' : 'pill-ns'}${extra}`}>{x.label}</span>;
}

/** The newest data time behind a result, for the page's "updated" line. */
function asOfOf(r: StudyResult | null): string | null {
  const t = (r?.provenance ?? []).map((p) => p.asOf).filter(Boolean).sort();
  return t.length ? t[t.length - 1] : null;
}

export function PageHead({ kicker, title, sub, actions }: { kicker: ReactNode; title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head wsp-head">
      <div>
        <p className="page-kicker">{kicker}</p>
        <h1 className="page-title">{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function CopyPython({ snippet }: { snippet?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="action-button"
      disabled={!snippet}
      title={snippet ? 'Copy the Python that reproduces this fit' : 'The API returned no Python for this result'}
      onClick={() => {
        if (!snippet) return;
        void navigator.clipboard?.writeText(snippet).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? 'Copied' : 'Copy as Python'}
    </button>
  );
}

/** The headline answer: the driver's pass-through with its interval, the verdict, and the out-of-sample direction. */
export function Headline({ result, sample, unitWord }: { result: StudyResult; sample: boolean; unitWord: [string, string] }) {
  const p = result.payload as ModelPayload;
  const reg = firstRegressor(p);
  const c = p.coefficients.find((k) => k.term === reg?.id);
  const wf = p.walkForward;
  const hits = wf.points.filter((x) => x.hit).length;
  return (
    <section className="card wsp-headline" aria-label="Headline answer">
      <div className="wsp-hl-top">
        <span className="eyebrow">Headline answer</span>
        {sample && <span className="tag-sample">sample</span>}
      </div>
      {verdictPill(result.verdict)}
      {c ? (
        <>
          <p className="wsp-big">
            <span className="mono">{c.estimate.toFixed(3)}</span> <span className="wsp-big-unit">pass-through</span>
          </p>
          <p className="wsp-ci mono">
            95% CI {signed(c.ciLow, 2)} to {signed(c.ciHigh, 2)} · p {fmtP(c.p)}
          </p>
        </>
      ) : (
        <p className="wsp-ci">The fit returned no slope for the driver.</p>
      )}
      <p className="wsp-finding">{p.finding}</p>
      <div className="wsp-oos">
        <span className="eyebrow">Out-of-sample direction</span>
        {wf.points.length ? (
          <b>
            {hits} of {wf.points.length} held-out {wf.points.length === 1 ? unitWord[0] : unitWord[1]}
            {wf.ciLow != null && wf.ciHigh != null && (
              <span className="dim mono">
                {' '}
                · {Math.round(wf.ciLow * 100)}–{Math.round(wf.ciHigh * 100)}%
              </span>
            )}
          </b>
        ) : (
          <span className="dim">Not returned: too few rows to hold any out.</span>
        )}
      </div>
      {!sample && <ReproKey result={result} />}
    </section>
  );
}

/** The "Observed relationship" card header: verdict, pass-through, fit and sample size. */
export function RelationshipHead({ result, unitWord }: { result: StudyResult; unitWord: [string, string] }) {
  const p = result.payload as ModelPayload;
  const reg = firstRegressor(p);
  const c = p.coefficients.find((k) => k.term === reg?.id);
  return (
    <div className="wsp-rel-head">
      <div className="wsp-rel-title">
        <h2>Observed relationship</h2>
        {verdictPill(result.verdict)}
      </div>
      <p className="mono wsp-rel-stats">
        {c && (
          <>
            Pass-through β {c.estimate.toFixed(2)} [{c.ciLow.toFixed(2)}, {c.ciHigh.toFixed(2)}] ·{' '}
          </>
        )}
        R² {p.fit.r2.toFixed(2)} · {p.fit.n} {p.fit.n === 1 ? unitWord[0] : unitWord[1]}
      </p>
    </div>
  );
}

const DETAIL_TABS = ['Coefficients', 'Fit & diagnostics', 'Robustness', 'Model comparison', 'Data', 'Cleaning log', 'API calls'] as const;
type DetailTab = (typeof DETAIL_TABS)[number];

export function ModelDetails({ result, cleaning, onInspect }: { result: StudyResult; cleaning: { usedBy: string; provenance: StudyResult['provenance'] }[]; onInspect: () => void }) {
  const [tab, setTab] = useState<DetailTab>('Coefficients');
  const p = result.payload as ModelPayload;
  const u = useMemo(() => modelUnits(result), [result]);
  const log = useMemo(() => cleaningLog([...cleaning, { usedBy: 'Model', provenance: result.provenance }]), [cleaning, result.provenance]);
  const wf = p.walkForward;
  return (
    <section className="card wsp-details" aria-label="Model details">
      <div className="tabs-v4 wsp-tabs" role="tablist" aria-label="Model details">
        {DETAIL_TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
        <button type="button" className="wb-link wsp-how" onClick={onInspect}>
          How this was computed
        </button>
      </div>
      <div className="wsp-tabpanel" role="tabpanel" aria-label={tab}>
        {tab === 'Coefficients' && (
          <div className="wsp-coef">
            <div>
              <CoefficientsTable result={result} />
            </div>
            <aside className="wsp-fit">
              <span className="eyebrow">Fit summary</span>
              <FitSummary result={result} />
            </aside>
          </div>
        )}
        {tab === 'Fit & diagnostics' && (
          <>
            <DiagnosticRow p={p} unit={u.y} />
            <DiagnosticsTable p={p} />
          </>
        )}
        {tab === 'Robustness' && (
          <div className="wsp-robust">
            <div>
              <span className="eyebrow">Walk-forward, fitted only on earlier rows</span>
              {wf.points.length ? (
                <p>
                  The sign of the move was called right on <b>{wf.points.filter((x) => x.hit).length}</b> of <b>{wf.points.length}</b> held-out rows
                  {wf.rate != null && ` (${Math.round(wf.rate * 100)}%`}
                  {wf.ciLow != null && wf.ciHigh != null && `, interval ${Math.round(wf.ciLow * 100)}–${Math.round(wf.ciHigh * 100)}%`}
                  {wf.rate != null && ')'}
                  {wf.p != null && `, p ${fmtP(wf.p)} against a coin flip`}.
                </p>
              ) : (
                <p className="dim">Not returned: too few rows to hold any out.</p>
              )}
            </div>
            <div>
              <span className="eyebrow">Shuffled timing</span>
              <p>
                The real fit scored {p.placebo.observed.toFixed(2)}. Against {p.placebo.shuffled.length} fits with the timing shuffled, p {fmtP(p.placebo.p)}: the
                share of shuffles that did at least as well.
              </p>
            </div>
          </div>
        )}
        {tab === 'Model comparison' && <ComparisonTable p={p} />}
        {tab === 'Data' && <DataTable p={p} u={u} />}
        {tab === 'Cleaning log' && <CleaningLog log={log} />}
        {tab === 'API calls' && <ApiCallsInline />}
      </div>
    </section>
  );
}

export function TakeItFurther() {
  return (
    <nav className="wsp-further" aria-label="Take it further">
      <span className="eyebrow">Take it further</span>
      <Link href="/backtest">Backtest this relationship →</Link>
      <Link href="/ledger">See every test in the research ledger →</Link>
      <Link href="/notebook">Open in notebook →</Link>
      <span className="dim small">Statistical association is not a trading recommendation.</span>
    </nav>
  );
}

export function updatedLine(r: StudyResult | null): string {
  const t = asOfOf(r);
  return t ? `Data as of ${formatDay(t, false)} ${formatClock(t)}` : '';
}
