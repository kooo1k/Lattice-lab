'use client';

import type { StudyResult } from '@contracts';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, describeError } from '@/lib/api';
import { backtestData } from '@/lib/backtest';
import { ENGINE_OFFLINE, NEEDS_ENGINE } from '@/lib/engineMode';
import { keyOf } from '@/lib/ledger';
import { provenanceTitle } from '@/lib/freshness';
import { rememberRerunOriginal, rerunDifferences, rerunOriginal } from '@/lib/rerun';
import { studyDisplayName } from '@/lib/studyNames';
import { modelUnits } from '@/lib/units';
import { AppPageHeader } from './AppPageHeader';
import { Results as BacktestResults } from './BacktestPage';
import { useEngineOffline } from './EngineBoundary';
import { CoefficientsTable, DiagnosticRow, FitSummary, Panes } from './ModelFitView';
import { State } from './State';
import { ProvenanceLine, StudyResultView } from './StudyResultView';

type Load = { result: StudyResult } | { error: string } | null;
type Source = 'saved' | 'rerun';

function useResult(id: string | null, source: Source) {
  const offline = useEngineOffline();
  const [load, setLoad] = useState<Load>(null);
  const pending = useRef<Promise<StudyResult> | null>(null);
  useEffect(() => {
    if (!id || offline) return;
    let active = true;
    pending.current ??= source === 'saved' ? api.savedStudy(id) : api.rerun(id);
    pending.current.then((result) => {
      if (active) setLoad({ result });
    }).catch((error: unknown) => {
      if (!active) return;
      const missing = source === 'saved' ? 'This saved study could not be found.' : 'No saved run matches this key.';
      setLoad({ error: error instanceof ApiError && error.status === 404 ? missing : describeError(error) });
    });
    return () => { active = false; };
  }, [id, source, offline]);
  return load;
}

function studyTitle(result: StudyResult) {
  const payload = result.payload;
  const label = typeof result.params.label === 'string' ? result.params.label : null;
  const title = 'title' in payload && typeof payload.title === 'string' ? payload.title : null;
  return studyDisplayName(result.studyId, label || title || result.studyId.replaceAll('_', ' '));
}

function StudyOutput({ result }: { result: StudyResult }) {
  const backtest = backtestData(result);
  if (backtest) return <BacktestResults data={backtest} result={result} showRepro={false} />;
  if (result.payload.kind !== 'model') return <StudyResultView result={result} name={studyTitle(result)} />;
  const units = modelUnits(result);
  return (
    <>
      <section className="card" aria-label="Model fit">
        <FitSummary result={result} />
        <CoefficientsTable result={result} />
        <ProvenanceLine provenance={result.provenance} />
      </section>
      <Panes p={result.payload} u={units} linked title={provenanceTitle(result.provenance)} />
      <DiagnosticRow p={result.payload} unit={units.y} />
    </>
  );
}

export function SavedStudyResult({ id }: { id: string }) {
  const router = useRouter();
  const offline = useEngineOffline();
  const load = useResult(id, 'saved');
  const result = load && 'result' in load ? load.result : null;
  const reproKey = keyOf(result);
  return (
    <div className="page">
      <AppPageHeader title={result ? studyTitle(result) : 'Saved study'} metadata="Shared result" actions={
        <button type="button" className="action-button" disabled={offline || !reproKey}
          title={offline ? NEEDS_ENGINE : !reproKey && result ? 'This study has no reproducibility key' : undefined}
          onClick={() => {
            if (!result || !reproKey || offline) return;
            rememberRerunOriginal(result);
            router.push(`/rerun?key=${reproKey}`);
          }}>
          Re-run exactly
        </button>
      } />
      {offline ? <State kind="empty" title={ENGINE_OFFLINE} />
        : !load ? <State kind="loading" title="Opening the saved study…" />
        : 'error' in load ? <State kind="error" title="The saved study could not be opened" error={load.error} />
        : <StudyOutput result={load.result} />}
    </div>
  );
}

export function RerunResult({ reproKey }: { reproKey: string | null }) {
  const offline = useEngineOffline();
  const load = useResult(reproKey, 'rerun');
  const original = reproKey ? rerunOriginal(reproKey) : null;
  const result = load && 'result' in load ? load.result : null;
  const diffs = reproKey && result ? rerunDifferences(reproKey, result, original) : [];
  return (
    <div className="page">
      <AppPageHeader title={result ? studyTitle(result) : 'Re-run exactly'} metadata="Reproducibility" />
      {offline ? <State kind="empty" title={ENGINE_OFFLINE} />
        : !reproKey ? <State kind="empty" title="A valid reproducibility key is required">Use a link with one 64-character lowercase hexadecimal key.</State>
        : !load ? <State kind="loading" title="Checking the saved run…" />
        : 'error' in load ? <State kind="error" title="The re-run did not complete" error={load.error} />
        : (
          <>
            <section className="card" aria-label="Reproduction status" role="status">
              <h2>{diffs.length ? 'Saved result differed' : 'Saved result retrieved'}</h2>
              {diffs.length ? <ul>{diffs.map((diff, i) => <li key={i}>{diff}</li>)}</ul>
                : <p className="muted">{original ? 'The live API returned an archived result that matches the shared study.' : 'The live API returned the archived result under this key.'}</p>}
            </section>
            <StudyOutput result={load.result} />
          </>
        )}
    </div>
  );
}
