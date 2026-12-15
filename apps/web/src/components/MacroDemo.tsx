'use client';

import type { Instrument, StudyResult } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { fmtNum } from '@/lib/format';
import { provenanceTitle } from '@/lib/freshness';
import { modelUnits } from '@/lib/units';
import { cellKey, regimeMapAssets, regimeMapTable, type Edge } from '@/lib/regimeMap';
import { AppShell } from './AppShell';
import { AppPageHeader } from './AppPageHeader';
import { CoefficientsTable, FitSummary, Panes } from './ModelFitView';
import { AssumptionWarnings } from './MacroStudies';
import { verdictPill } from './ModelPage';
import { useReportProvenance } from './ProvenanceProvider';
import { State } from './State';
import { ResultPlaceholder } from './ResultPlaceholder';
import { ProvenanceLine } from './StudyResultView';

type DemoKey = 'macroModel' | 'compass' | 'regimes';
type Run = { result: StudyResult } | { error: string };
const STUDIES: { key: Exclude<DemoKey, 'regimes'>; title: string }[] = [
  { key: 'macroModel', title: 'Macro model' },
  { key: 'compass', title: 'Cross-asset links to real yields' },
];
const REGIME_STATES = ['calm', 'normal', 'stressed'] as const;

export function MacroDemo() {
  const [runs, setRuns] = useState<Partial<Record<DemoKey, Run>>>({});
  const [asset, setAsset] = useState('');
  const [instruments, setInstruments] = useState<Instrument[]>([]);

  useEffect(() => {
    let active = true;
    const show = (key: DemoKey, run: Run) => {
      if (active) setRuns((current) => ({ ...current, [key]: run }));
    };
    api.instruments().then((items) => {
      if (active) setInstruments(items);
    }).catch(() => undefined);
    api.demoStudies().then((requests) => {
      if (!active) return;
      if (typeof requests.macroModel?.params.y === 'string') setAsset(requests.macroModel.params.y);
      for (const { key } of STUDIES) {
        const request = requests[key];
        if (!request) {
          show(key, { error: 'This study is missing from the demo catalogue.' });
          continue;
        }
        api.runStudy({ ...request, workspaceId: 'macro' })
          .then((result) => show(key, { result }))
          .catch((error: unknown) => show(key, { error: describeError(error) }));
      }
      const model = requests.macroModel;
      if (typeof model?.params.y === 'string') {
        api.runStudy({ studyId: 'regime_shading', params: { y: model.params.y }, range: model.range, workspaceId: 'macro' })
          .then((result) => show('regimes', { result }))
          .catch((error: unknown) => show('regimes', { error: describeError(error) }));
      }
    }).catch((error: unknown) => {
      for (const { key } of STUDIES) show(key, { error: describeError(error) });
    });
    return () => { active = false; };
  }, []);

  useReportProvenance('macro-demo', useMemo(() => [...STUDIES, { key: 'regimes' as const, title: 'Volatility regimes' }].flatMap(({ key, title }) => {
    const run = runs[key];
    return run && 'result' in run ? [{ usedBy: title, provenance: run.result.provenance }] : [];
  }), [runs]));
  const symbol = instruments.find((item) => item.id === asset)?.symbol ?? asset.toUpperCase();

  return (
    <AppShell workspace="macro">
      <main className="mw macro-page">
        <AppPageHeader title={symbol ? `Macro liquidity · ${symbol}` : 'Macro liquidity'} />
        {STUDIES.map(({ key, title }) => {
          const run = runs[key];
          return (
            <section key={key} className={key === 'macroModel' ? 'macro-model-result' : 'card bt-chart'} aria-label={title}>
              <div className="mw-card-head"><h2>{title}</h2></div>
              {!run ? (key === 'macroModel'
                ? <ResultPlaceholder status={`Loading ${title.toLowerCase()}…`} charts={1} />
                : <State kind="loading" title={`Loading ${title.toLowerCase()}…`} compact />) :
                'error' in run ? <State kind="error" title="Study unavailable" error={run.error} compact /> :
                <DemoResult study={key} result={run.result} instruments={instruments} regimes={runs.regimes} />}
            </section>
          );
        })}
      </main>
    </AppShell>
  );
}

function DemoResult({ study, result, instruments, regimes }: { study: DemoKey; result: StudyResult; instruments: Instrument[]; regimes?: Run }) {
  const payload = result.payload;
  const regimeResult = regimes && 'result' in regimes ? regimes.result : null;
  const shading = regimeResult?.payload.kind === 'overlay' ? regimeResult.payload.shading : undefined;
  const regimeError = regimes && 'error' in regimes ? regimes.error : regimeResult?.refusal?.reason;
  if (result.refusal) return <State kind="error" title="Study unavailable" error={result.refusal.reason} compact />;
  return (
    <>
      {study === 'macroModel' && payload.kind === 'model' ? (
        <>
          <div className="macro-result-summary">
            <div className="card macro-verdict">
              <div className="app-study-verdict" aria-label="Verdict">
                {verdictPill(result.verdict)} <span>{payload.fit.n} observations</span>
              </div>
              <AssumptionWarnings result={result} nameOf={(id) => instruments.find((instrument) => instrument.id === id)?.name ?? id} />
            </div>
            <div className="card app-model-diagnostics">
              <CoefficientsTable result={result} />
              <FitSummary result={result} />
            </div>
          </div>
          <section className="card mw-time" aria-label="Time series">
            <div className="mw-card-head">
              <h2>Over time</h2>
              {shading?.length ? (
                <span className="regime-legend" role="group" aria-label="Volatility regimes" title={regimeResult ? provenanceTitle(regimeResult.provenance) : undefined}>
                  {REGIME_STATES.map((state) => <span className="rm-state-name" key={state}><i className={`rt-${state}`} aria-hidden="true" /> {state}</span>)}
                </span>
              ) : regimeError ? <span className="dim" title={regimeError}>Volatility regimes unavailable</span> : null}
            </div>
            <Panes p={payload} u={modelUnits(result)} linked compact regimeStates={shading} primaryRegimeOverlay title={provenanceTitle(result.provenance)} />
          </section>
        </>
      ) : study === 'compass' && payload.kind === 'lens' ? (
        <Compass result={result} instruments={instruments} />
      ) : <State kind="error" title="Unexpected study result" compact />}
      <ProvenanceLine provenance={result.provenance} />
    </>
  );
}

const estimate = (edge: Edge | null | undefined) => edge
  ? `${fmtNum(edge.value, 2)}${edge.lo != null && edge.hi != null ? ` [${fmtNum(edge.lo, 2)}, ${fmtNum(edge.hi, 2)}]` : ''}`
  : 'Unavailable';

function Compass({ result, instruments }: { result: StudyResult; instruments: Instrument[] }) {
  const table = regimeMapTable(result);
  const window = Number(result.params.window);
  const rows = regimeMapAssets(result).map((id) => ({
    id,
    symbol: instruments.find((item) => item.id === id)?.symbol ?? id,
    cell: table.get(cellKey(id, window, 0)),
  }));
  if (!rows.some(({ cell }) => cell)) return <State kind="empty" title="No results for this window" compact />;
  return (
    <div className="mf-table-wrap">
      <table className="mt">
        <thead><tr><th>Asset</th><th>Correlation to BTC</th><th>β to real yields</th></tr></thead>
        <tbody>{rows.map(({ id, symbol, cell }) => (
          <tr key={id}><th scope="row">{symbol}</th><td>{estimate(cell?.corr)}</td><td>{estimate(cell?.beta)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}
