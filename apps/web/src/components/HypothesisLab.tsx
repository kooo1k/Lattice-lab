'use client';

// Hypothesis lab (HL-04, HL-06): an explicit test builder (cause, effect, timing, direction, sample, significance;
// nothing is read from free text), an optional note kept with the run, then the API's test battery, lead-lag
// profile, overall verdict, what would change it, and actions.
import { feedLabel } from '@/lib/provenance';
import { provenanceTitle, worstFreshness } from '@/lib/freshness';
import type { HypothesisResult, HypothesisSpec, Instrument, StudyResult } from '@contracts';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { reasonLabel } from '@/lib/reasons';
import { studyDisplayName } from '@/lib/studyNames';
import { fmtNum, fmtP, labelWords, verdictInfo } from '@/lib/format';
import { evidence, FREQ_LABEL, hypothesisPython, plainApiText, leadLagModel, TRANSFORM_LABEL, workspaceRefs } from '@/lib/hypothesis';
import {
  ALPHAS,
  builderFromParams,
  builderProblems,
  buildSpec,
  DIRECTION_OPTIONS,
  labHref,
  SAMPLE_FREQS,
  TIMINGS,
  timingAllowed,
  type LabBuilder,
} from '@/lib/labSpec';
import { WEEKEND_MODEL } from '@/lib/modelFit';
import { headline, sourceName } from '@/lib/inspector';
import { buildRegistry } from '@/lib/registry';
import { isoToSec } from '@/lib/time';
import { parseWorkspace, storageKey, workspaceReducer, type WorkspaceDoc } from '@/lib/workspace';
import { DEFAULT_WEEKEND_ASSET, initialWorkspace, workspaceHref } from '@/lib/workspaces';
import { Inspector, type Layer } from './Inspector';
import { LeadLagChart } from './LeadLagChart';
import { useReportProvenance } from './ProvenanceProvider';
import { BlinkCard } from './BlinkShare';
import { ParamSummary } from './ParamSummary';
import { State } from './State';
import { AppPageHeader } from './AppPageHeader';
import { AssumptionWarnings } from './MacroStudies';
import { VerdictBadge } from './StudyResultView';
import { useWorkspaceList } from './WorkspaceSwitcher';

import { Terms } from './Term';
import { useSnapshotMode } from './SnapshotStamp';
import { useDataEnd } from './useDataAsOf';
import { useEngineOffline } from './EngineBoundary';
import { NEEDS_ENGINE } from '@/lib/engineMode';
type Run =
  | { status: 'idle' }
  | { status: 'running'; spec: HypothesisSpec }
  | { status: 'ok'; result: HypothesisResult; note: string; href: string }
  | { status: 'error'; error: string; spec: HypothesisSpec; href: string };

const noteKey = (resultId: string) => `lattice.labNote.${resultId}`;

/** Series the lab can test: those with a price, yield or level the API serves daily. */
const TESTABLE = new Set(['crypto', 'solana_token', 'tokenized_stock', 'tokenized_commodity', 'rate', 'liquidity', 'fx']);

export function HypothesisLab() {
  const offline = useEngineOffline();
  const dataEnd = useDataEnd();
  const snapshot = useSnapshotMode();
  const params = useSearchParams();
  const router = useRouter();
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [ineligible, setIneligible] = useState<Map<string, string>>(new Map());
  const asOf = dataEnd == null ? null : new Date(dataEnd).toISOString().slice(0, 10);
  const [listError, setListError] = useState<string | null>(null);
  const [listTry, setListTry] = useState(0);
  const defaults = useMemo<LabBuilder>(() => {
    const to = asOf ?? '';
    return { cause: DEFAULT_WEEKEND_ASSET, effect: '', timing: 'weekend', direction: 'either', freq: '1w', from: WEEKEND_MODEL.from.slice(0, 10), to, alpha: 0.05 };
  }, [asOf]);
  const [b, setB] = useState<LabBuilder | null>(null);
  const [note, setNote] = useState('');
  const [run, setRun] = useState<Run>({ status: 'idle' });
  const [inspect, setInspect] = useState<number | null>(null);
  const [layer, setLayer] = useState<Layer>('glance');
  const seq = useRef(0);

  useEffect(() => {
    setListError(null);
    api
      .instruments()
      .then(setInstruments)
      .catch((e: unknown) => {
        setInstruments([]);
        setListError(describeError(e));
      });
    api.weekendAssets()
      .then(({ assets }) => setIneligible(new Map(assets.filter((asset) => !asset.eligible).map((asset) =>
        [asset.asset, reasonLabel(asset.ineligibleReason ?? 'Not eligible')]))))
      .catch(() => undefined);
  }, [listTry]);
  // The controls start from the link's settings, else the defaults, once the data date is known.
  useEffect(() => {
    if (b || !asOf) return;
    setB(builderFromParams(params, defaults));
  }, [asOf, b, defaults, params]);
  const series = useMemo(() => instruments.filter((i) => TESTABLE.has(i.assetClass)), [instruments]);
  const symbol = useCallback((id: string) => instruments.find((i) => i.id === id)?.symbol ?? id, [instruments]);
  const set = (patch: Partial<LabBuilder>) => setB((cur) => (cur ? { ...cur, ...patch } : cur));
  const problems = b && instruments.length ? builderProblems(b, instruments) : ['Loading the series…'];
  if (b) {
    for (const id of new Set([b.cause, ...(b.timing === 'weekend' ? [] : [b.effect])])) {
      const reason = ineligible.get(id);
      if (reason) problems.push(`${symbol(id)} · ${reason}`);
    }
  }

  const runSpec = useCallback(async (s: HypothesisSpec, n0: string, href: string, record = true) => {
    const n = ++seq.current;
    setInspect(null);
    setRun({ status: 'running', spec: s });
    try {
      const result = await api.runHypothesis(s, 'lab', record);
      if (n !== seq.current) return;
      // The note is the user's own words: kept with this result, never sent for interpretation.
      try {
        if (n0.trim()) window.localStorage.setItem(noteKey(result.id), n0.trim());
      } catch {
        /* storage refused: the note still shows for this session */
      }
      setRun({ status: 'ok', result, note: n0.trim(), href });
    } catch (e) {
      if (n === seq.current) setRun({ status: 'error', error: describeError(e), spec: s, href });
    }
  }, []);

  const submit = () => {
    if (!b || problems.length || offline) return;
    const href = labHref(b);
    router.replace(href, { scroll: false });
    void runSpec(buildSpec(b, instruments), note, href);
  };

  useEffect(() => {
    if (!offline || !b || !instruments.length || run.status !== 'idle' || problems.length) return;
    void runSpec(buildSpec(b, instruments), '', labHref(b), false);
  }, [b, instruments, offline, problems.length, run.status, runSpec]);

  const result = run.status === 'ok' ? run.result : null;
  const groups = useMemo(() => result?.tests.map((t) => ({ usedBy: `Lab · ${testName(t)}`, provenance: t.provenance })) ?? [], [result]);
  const provenance = useMemo(() => groups.flatMap((g) => g.provenance), [groups]);
  const stale = useMemo(() => (provenance.length ? worstFreshness(provenance) : null), [provenance]);
  useReportProvenance('lab', groups);
  const busy = run.status === 'running';
  const cause = instruments.find((i) => i.id === b?.cause);
  const weekend = b?.timing === 'weekend';

  return (
    <div className="lab">
      <AppPageHeader title={cause ? `Hypothesis lab · ${cause.symbol}` : 'Hypothesis lab'} actions={
        <button type="submit" className="btn-primary" form="lab-builder" disabled={offline || busy || problems.length > 0} title={offline ? NEEDS_ENGINE : undefined}>
          {busy ? 'Testing…' : 'Run tests'}
        </button>
      } />
      <section className="lab-card lab-claim" aria-label="Test builder">
        <form
          id="lab-builder"
          className="lab-builder"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <fieldset className="engine-fields" disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
          <label>
            <span>Cause</span>
            <select name="cause" value={b?.cause ?? ''} onChange={(e) => set({ cause: e.target.value })} disabled={!b || !series.length}>
              {!series.length && <option value="">{listError ? 'Series unavailable' : 'Loading…'}</option>}
              {series.map((i) => (
                <option key={i.id} value={i.id} disabled={ineligible.has(i.id)}>
                  {i.symbol} · {ineligible.get(i.id) ?? i.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Effect</span>
            <select name="effect" value={weekend ? (b?.cause ?? '') : (b?.effect ?? '')} onChange={(e) => set({ effect: e.target.value })} disabled={!b || weekend || !series.length}>
              <option value="">Pick a series</option>
              {series.map((i) => (
                <option key={i.id} value={i.id} disabled={ineligible.has(i.id)}>
                  {i.symbol} · {ineligible.get(i.id) ?? i.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Timing</span>
            <select name="timing" value={b?.timing ?? 'same'} onChange={(e) => set({ timing: e.target.value as LabBuilder['timing'] })} disabled={!b}>
              {TIMINGS.map((t) => (
                <option key={t.id} value={t.id} disabled={!timingAllowed(t.id, cause)}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Direction</span>
            <select name="direction" value={b?.direction ?? 'either'} onChange={(e) => set({ direction: e.target.value as LabBuilder['direction'] })} disabled={!b}>
              {DIRECTION_OPTIONS.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Sample from</span>
            <input name="from" type="date" value={b?.from ?? ''} max={b?.to} onChange={(e) => set({ from: e.target.value })} disabled={!b} />
          </label>
          <label>
            <span>to</span>
            <input name="to" type="date" value={b?.to ?? ''} min={b?.from} max={asOf ?? undefined} onChange={(e) => set({ to: e.target.value })} disabled={!b} />
          </label>
          <label>
            <span>Frequency</span>
            <select name="freq" value={weekend ? '1w' : (b?.freq ?? '1d')} onChange={(e) => set({ freq: e.target.value as LabBuilder['freq'] })} disabled={!b || weekend}>
              {SAMPLE_FREQS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Significance</span>
            <select name="alpha" value={String(b?.alpha ?? 0.05)} onChange={(e) => set({ alpha: Number(e.target.value) })} disabled={!b}>
              {ALPHAS.map((a) => (
                <option key={a} value={String(a)}>
                  {fmtNum(a * 100, 0)}%, FDR-adjusted
                </option>
              ))}
            </select>
          </label>
          <label className="lab-note">
            <span>Hypothesis note (optional)</span>
            <input name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} autoComplete="off" placeholder="Your own words, saved with the run" />
          </label>
          </fieldset>
        </form>
        {b && instruments.length > 0 && problems.length > 0 && <div className="dim small">{problems.join(' ')}</div>}
        {b && b.timing !== 'same' && b.timing !== 'weekend' && b.freq && (
          <div className="dim small">
            {b.timing === 'leads' ? 'The lag is chosen by the test from the data; the lead–lag profile shows each lag.' : 'Levels are tested for a shared long-run trend.'}
          </div>
        )}
      </section>

      {run.status === 'idle' && listError && (
        <State kind="error" title="The series list did not load" error={listError} action={{ label: 'Retry', onClick: () => setListTry((n) => n + 1) }}>
          Tests need the Lattice API. Nothing was run.
        </State>
      )}
      {run.status === 'idle' && !listError && (
        <State kind="empty" title="Set the test and press Run tests">
          The API runs the battery for that timing and gives one verdict with everything behind it.
        </State>
      )}
      {run.status === 'running' && <State kind="loading" title="Running the test battery…" />}
      {run.status === 'error' && (
        <State kind="error" title="The tests could not be run" error={run.error} action={offline ? undefined : { label: 'Retry', onClick: () => void runSpec(run.spec, note, run.href) }} />
      )}

      {result && (
        <>
        <VerdictCard result={result} />
        <div className="lab-grid">
          <section className="lab-card lab-main" aria-label="Test battery">
            <div className="lab-head">
              <h2>Test battery</h2>
              <span className="muted">
                {result.total} tests · {FREQ_LABEL[result.spec.sample.freq] ?? result.spec.sample.freq}
              </span>
            </div>
            <div className="lab-spec">
              <ParamSummary studyId="" params={result.spec as unknown as Record<string, unknown>} nameOf={(id) => instruments.find((i) => i.id === id)?.name ?? id} limit={Infinity} />
            </div>
            {run.status === 'ok' && run.note && (
              <p className="lab-note-line">
                <span className="dim">Your note:</span> {run.note}
              </p>
            )}
            {!snapshot && stale?.status === 'stale' && (
              <p className="lab-stale small" role="status">
                <span className="stale-tag">stale</span> {stale.reason}
              </p>
            )}
            {evidence(result).mismatch && <div className="lab-warn small pad">{evidence(result).mismatch}</div>}
            <div className="lab-tests" role="table" aria-label="Tests">
              <div className="lab-test lab-test-head" role="row">
                <span role="columnheader">Test</span>
                <span role="columnheader">What it checks</span>
                <span role="columnheader">Result</span>
                <span role="columnheader" className="right">
                  Verdict
                </span>
              </div>
              {result.tests.map((t, i) => (
                <TestLine key={`${t.studyId}-${i}`} t={t} active={inspect === i} onInspect={() => setInspect(inspect === i ? null : i)} />
              ))}
              {result.tests.length === 0 && <div className="muted pad">The API returned no test results.</div>}
            </div>
            <div className="lab-leadlag">
              <div className="lab-head sub">
                <h3>Lead–lag profile</h3>
                <span className="muted small">
                  Correlation of {symbol(result.spec.cause.instrumentId)} {TRANSFORM_LABEL[result.spec.cause.transform]} with{' '}
                  {symbol(result.spec.effect.instrumentId)} {TRANSFORM_LABEL[result.spec.effect.transform]} at each lag
                </span>
              </div>
              <LeadLagChart
                model={leadLagModel(result.leadLag)}
                freq={result.spec.sample.freq}
                causeName={`${symbol(result.spec.cause.instrumentId)} ${TRANSFORM_LABEL[result.spec.cause.transform]}`}
                effectName={`${symbol(result.spec.effect.instrumentId)} ${TRANSFORM_LABEL[result.spec.effect.transform]}`}
              />
            </div>
          </section>

          {inspect != null && result.tests[inspect] ? (
            <div className="lab-side lab-inspect">
              <Inspector
                target={{ kind: 'study', name: testName(result.tests[inspect]), result: result.tests[inspect] }}
                layer={layer}
                onLayer={setLayer}
                onClose={() => setInspect(null)}
                symbol={symbol}
              />
            </div>
          ) : (
            <aside className="lab-side" aria-label="Verdict and actions">
              <section className="lab-card">
                <h2 className="lab-h">What would change the verdict</h2>
                {result.wouldChange.length ? (
                  <ul className="lab-bullets">
                    {result.wouldChange.map((w, i) => (
                      <li key={i}>{plainApiText(w, result.tests.map((t) => t.studyId))}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted small">The API listed nothing that would change it.</p>
                )}
              </section>
              {run.status === 'ok' && <Actions result={result} note={run.note} href={run.href} onRetest={() => void runSpec(result.spec, note, run.href)} busy={busy} />}
              <div className="lab-prov dim small">
                {provenance.length
                  ? [...new Set(provenance.map((p) => `${sourceName(p)} · ${feedLabel(p)}`))].join(' · ')
                  : 'No provenance returned for these tests.'}
                {provenance.some((p) => p.sample) && <span className="tag-sample">sample</span>}
              </div>
            </aside>
          )}
        </div>
        </>
      )}
    </div>
  );
}

function testName(t: StudyResult): string {
  return studyDisplayName(t.studyId, labelWords(t.payload.kind === 'lens' || t.payload.kind === 'pane' ? t.payload.title : t.studyId));
}

function TestLine({ t, active, onInspect }: { t: StudyResult; active: boolean; onInspect: () => void }) {
  const h = headline(t);
  const firstCheck = t.method.assumptions[0];
  const what =
    t.payload.kind === 'test'
      ? t.payload.question
      : (t.method.formula ?? (firstCheck ? `${firstCheck.name}: ${firstCheck.detail}` : `${t.payload.kind} from ${t.method.model}`));
  const res = h
    ? [`${h.name} ${fmtNum(h.value)}`, h.p != null ? `p ${fmtP(h.p)}` : null, h.q != null ? `q ${fmtP(h.q)}` : null].filter(Boolean).join(', ')
    : '—';
  return (
    <div className={`lab-test${active ? ' active' : ''}`} role="row">
      <span role="cell" className="lab-test-name">
        <Terms text={testName(t)} />
        <AssumptionWarnings result={t} compact />
      </span>
      <span role="cell" className="muted">
        {plainApiText(what, [t.studyId])}
      </span>
      <span role="cell" className="mono small" title={provenanceTitle(t.provenance)}>
        <Terms text={res} />
      </span>
      <span role="cell" className="right lab-test-verdict">
        <VerdictBadge verdict={t.verdict ?? (t.payload.kind === 'test' ? t.payload.verdict : undefined)} />
        <button type="button" className="btn-mini" aria-pressed={active} onClick={onInspect} title="Glance, Explain, Prove">
          Inspect
        </button>
      </span>
    </div>
  );
}

function VerdictCard({ result }: { result: HypothesisResult }) {
  const v = verdictInfo(result.overall);
  const e = evidence(result);
  return (
    <section className={`lab-card lab-verdict tone-${v?.tone ?? 'neutral'}`} aria-label="Overall verdict">
      <div className="lab-verdict-k">Overall verdict</div>
      <div className="lab-verdict-v">{v?.label ?? result.overall}</div>
      <div className="lab-meter-head">
        <span>Evidence strength</span>
        <span className="mono">{e.label}</span>
      </div>
      <div className="lab-meter" role="meter" aria-valuemin={0} aria-valuemax={result.total} aria-valuenow={result.passed} aria-label="Tests passed">
        <div style={{ width: `${e.share * 100}%` }} />
      </div>
    </section>
  );
}

// ---------- actions (HL-06) ----------

function Actions({ result, note, href, onRetest, busy }: { result: HypothesisResult; note: string; href: string; onRetest: () => void; busy: boolean }) {
  const offline = useEngineOffline();
  const spec = result.spec;
  const workspaces = useWorkspaceList();
  const router = useRouter();
  const [target, setTarget] = useState('macro');
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 6000);
    return () => clearTimeout(t);
  }, [msg]);

  const copy = (text: string, done: string) =>
    navigator.clipboard
      .writeText(text)
      .then(() => setMsg({ text: done }))
      .catch(() => setMsg({ text: 'The browser refused the clipboard.', error: true }));

  const addToWorkspace = async () => {
    const refs = workspaceRefs(result);
    if (!refs.length) return setMsg({ text: 'These results have nothing a workspace can show.', error: true });
    const entry = workspaces.find((w) => w.id === target);
    if (!entry) return;
    try {
      let doc: WorkspaceDoc | null = parseWorkspace(window.localStorage.getItem(storageKey(entry.id)));
      if (!doc) doc = initialWorkspace(buildRegistry(await api.studies()), entry);
      const before = doc.items.length;
      for (const ref of refs) doc = workspaceReducer(doc, { type: 'add', ref });
      // Select the hypothesis's sample so lenses and tests run on it.
      doc = workspaceReducer(doc, { type: 'select', range: { from: isoToSec(spec.sample.from), to: isoToSec(spec.sample.to) } });
      window.localStorage.setItem(storageKey(entry.id), JSON.stringify(doc));
      const added = doc.items.length - before;
      setMsg({ text: added ? `Added ${added} to ${entry.name}. Opening it…` : `${entry.name} already has these. Opening it…` });
      router.push(workspaceHref(entry.id));
    } catch (e) {
      setMsg({ text: `Could not add to the workspace: ${describeError(e)}`, error: true });
    }
  };

  return (
    <section className="lab-card lab-actions" aria-label="Use it">
      <h2 className="lab-h">Use it</h2>
      <div className="lab-add">
        <button type="button" className="lab-action primary" onClick={() => void addToWorkspace()} disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
          Add to workspace as a link
          <span className="small">its tests, on this sample</span>
        </button>
        <select name="workspace" aria-label="Workspace" value={target} onChange={(e) => setTarget(e.target.value)}>
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </div>
      <button type="button" className="lab-action" onClick={onRetest} disabled={offline || busy} title={offline ? NEEDS_ENGINE : undefined}>
        Re-test now
        <span className="small">runs the battery again with the current settings</span>
      </button>
      <button type="button" className="lab-action" onClick={() => void copy((note ? `# Note: ${note.replace(/\n/g, ' ')}\n` : '') + hypothesisPython(result), 'Copied the full analysis as Python.')}>
        Copy the full analysis as Python
      </button>
      <button type="button" className="lab-action" onClick={() => void copy(window.location.origin + href, 'Copied a link that opens this test.')}>
        Copy a link to this test
      </button>
      <div className="lab-blink">
        <span className="lab-label">Share as Blink</span>
        {offline ? <button type="button" className="wb-ctl" disabled title={NEEDS_ENGINE}>Open Blink</button> : result.blinkUrl ? (
          <BlinkCard blinkUrl={result.blinkUrl} />
        ) : (
          <span className="small muted">The API returned no Blink link for this result.</span>
        )}
      </div>
      <div aria-live="polite" className={`small ${msg?.error ? 'error' : 'muted'}`}>
        {msg?.text ?? ''}
      </div>
    </section>
  );
}
