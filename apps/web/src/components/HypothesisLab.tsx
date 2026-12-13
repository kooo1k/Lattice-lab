'use client';

// Hypothesis lab (HL-04, HL-06), after the "Hypothesis" design: claim, parsed spec as editable chips, test battery,
// lead-lag profile, overall verdict, what would change it, and actions.
import { feedLabel } from '@/lib/provenance';
import { provenanceTitle } from '@/lib/freshness';
import type { HypothesisResult, HypothesisSpec, Instrument, StudyResult } from '@contracts';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, describeError } from '@/lib/api';
import { fmtNum, fmtP, verdictInfo } from '@/lib/format';
import {
  CAUSE_TRANSFORMS,
  DIRECTION_LABEL,
  DIRECTIONS,
  EFFECT_TRANSFORMS,
  evidence,
  FREQ_LABEL,
  FREQS,
  hypothesisPython,
  labHref,
  plainApiText,
  leadLagModel,
  specChips,
  TRANSFORM_LABEL,
  workspaceRefs,
  type ChipKey,
} from '@/lib/hypothesis';
import { headline, sourceName } from '@/lib/inspector';
import { buildRegistry } from '@/lib/registry';
import { isoToSec } from '@/lib/time';
import { parseWorkspace, storageKey, workspaceReducer, type WorkspaceDoc } from '@/lib/workspace';
import { initialWorkspace, workspaceHref } from '@/lib/workspaces';
import { Inspector, type Layer } from './Inspector';
import { LeadLagChart } from './LeadLagChart';
import { useReportProvenance } from './ProvenanceProvider';
import { BlinkCard } from './BlinkShare';
import { State } from './State';
import { VerdictBadge, StaleTag } from './StudyResultView';
import { useWorkspaceList } from './WorkspaceSwitcher';

const DEFAULT_CLAIM = 'Weekend trading in tokenized NVDA predicts Monday’s open';
/** Claims the API's parser accepts: a weekend-open claim, a prediction, a correlation. */
const EXAMPLES = ['Bitcoin predicts Solana', '10-year TIPS yield predicts Bitcoin', DEFAULT_CLAIM];

type Run =
  | { status: 'idle' }
  | { status: 'parsing' }
  | { status: 'running'; spec: HypothesisSpec }
  | { status: 'ok'; spec: HypothesisSpec; result: HypothesisResult }
  | { status: 'error'; stage: 'parse' | 'run'; error: string; spec?: HypothesisSpec; unsupported?: boolean };

export function HypothesisLab() {
  const params = useSearchParams();
  const router = useRouter();
  const initial = params.get('claim');
  const [claim, setClaim] = useState(initial ?? DEFAULT_CLAIM);
  const [spec, setSpec] = useState<HypothesisSpec | null>(null);
  /** The claim the current spec was parsed from: when the box still says this, Re-test keeps chip edits. */
  const [parsedFrom, setParsedFrom] = useState<string | null>(null);
  const [edited, setEdited] = useState(false);
  const [run, setRun] = useState<Run>({ status: 'idle' });
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [editing, setEditing] = useState<ChipKey | null>(null);
  const [inspect, setInspect] = useState<number | null>(null);
  const [layer, setLayer] = useState<Layer>('glance');
  const seq = useRef(0);

  useEffect(() => {
    api.instruments().then(setInstruments).catch(() => setInstruments([]));
  }, []);
  const symbol = useCallback((id: string) => instruments.find((i) => i.id === id)?.symbol ?? id, [instruments]);

  const runSpec = useCallback(async (s: HypothesisSpec) => {
    const n = ++seq.current;
    setInspect(null);
    setRun({ status: 'running', spec: s });
    try {
      const result = await api.runHypothesis(s);
      if (n !== seq.current) return;
      // The chips describe the spec the API tested, as it echoes it back (it normalises the sample's timestamps).
      setSpec(result.spec);
      setRun({ status: 'ok', spec: result.spec, result });
    } catch (e) {
      if (n === seq.current) setRun({ status: 'error', stage: 'run', error: describeError(e), spec: s });
    }
  }, []);

  const parseAndRun = useCallback(
    async (text: string) => {
      const c = text.trim();
      if (!c) return;
      const n = ++seq.current;
      setRun({ status: 'parsing' });
      setEditing(null);
      try {
        const s = await api.parseHypothesis(c);
        if (n !== seq.current) return;
        setSpec(s);
        setParsedFrom(c);
        setEdited(false);
        void runSpec(s);
      } catch (e) {
        if (n === seq.current) setRun({ status: 'error', stage: 'parse', error: describeError(e), unsupported: e instanceof ApiError && e.status === 400 });
      }
    },
    [runSpec],
  );

  // A link with ?claim= runs it straight away.
  const ran = useRef(false);
  useEffect(() => {
    if (initial && !ran.current) {
      ran.current = true;
      void parseAndRun(initial);
    }
  }, [initial, parseAndRun]);

  const submit = () => {
    const c = claim.trim();
    if (!c) return;
    router.replace(labHref(c), { scroll: false });
    if (spec && parsedFrom === c && edited) void runSpec(spec);
    else void parseAndRun(c);
  };

  const result = run.status === 'ok' ? run.result : null;
  const groups = useMemo(() => result?.tests.map((t) => ({ usedBy: `Lab · ${testName(t)}`, provenance: t.provenance })) ?? [], [result]);
  const provenance = useMemo(() => groups.flatMap((g) => g.provenance), [groups]);
  useReportProvenance('lab', groups);
  const busy = run.status === 'parsing' || run.status === 'running';

  return (
    <div className="lab">
      <section className="lab-card lab-claim" aria-label="Claim">
        <label htmlFor="claim" className="lab-label">
          State your hypothesis in plain words
        </label>
        <form
          className="lab-claim-row"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input id="claim" value={claim} onChange={(e) => setClaim(e.target.value)} placeholder={DEFAULT_CLAIM} maxLength={300} autoComplete="off" />
          <button type="submit" className="btn-run" disabled={busy || !claim.trim()}>
            {busy ? 'Testing…' : spec && parsedFrom === claim.trim() && edited ? 'Re-test' : 'Run tests'}
          </button>
        </form>
        {spec && (
          <SpecChips
            spec={spec}
            instruments={instruments}
            symbol={symbol}
            editing={editing}
            onEdit={setEditing}
            onChange={(s) => {
              setSpec(s);
              setEdited(true);
            }}
          />
        )}
        {edited && run.status !== 'running' && <div className="dim small">Changed. Press Re-test to run the battery with these settings.</div>}
      </section>

      {run.status === 'idle' && (
        <State kind="empty" title="Type a claim and press Run tests">
          Lattice turns it into a testable spec, runs a battery chosen for that kind of claim, and gives one verdict with everything behind it.
        </State>
      )}
      {run.status === 'parsing' && <State kind="loading" title="Reading the claim…" />}
      {run.status === 'running' && <State kind="loading" title="Running the test battery…" />}
      {run.status === 'error' && (
        <State
          kind="error"
          title={run.stage === 'parse' ? 'The claim could not be read' : 'The tests could not be run'}
          error={run.error}
          action={run.unsupported ? undefined : { label: 'Retry', onClick: () => (run.stage === 'run' && run.spec ? void runSpec(run.spec) : void parseAndRun(claim)) }}
        >
          {run.unsupported && (
            <>
              Claims it can test name two known series and a link, for example{' '}
              {EXAMPLES.map((x, i) => (
                <span key={x}>
                  {i > 0 && ', '}
                  <button type="button" className="wb-link" onClick={() => { setClaim(x); router.replace(labHref(x), { scroll: false }); void parseAndRun(x); }}>
                    &ldquo;{x}&rdquo;
                  </button>
                </span>
              ))}
              .
            </>
          )}
        </State>
      )}

      {result && (
        <div className="lab-grid">
          <section className="lab-card lab-main" aria-label="Test battery">
            <div className="lab-head">
              <h2>Test battery</h2>
              <span className="muted">
                {result.total} tests · {FREQ_LABEL[result.spec.sample.freq] ?? result.spec.sample.freq}
              </span>
            </div>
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
              <VerdictCard result={result} />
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
              <Actions result={result} spec={run.status === 'ok' ? run.spec : result.spec} onRetest={() => void runSpec(spec ?? result.spec)} busy={busy} />
              <div className="lab-prov dim small">
                {provenance.length
                  ? [...new Set(provenance.map((p) => `${sourceName(p)} · ${feedLabel(p)}`))].join(' · ')
                  : 'No provenance returned for these tests.'}
                {provenance.some((p) => p.sample) && <span className="tag-sample">sample</span>}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

function testName(t: StudyResult): string {
  if (t.payload.kind === 'lens' || t.payload.kind === 'pane') return t.payload.title;
  const w = t.studyId.replace(/_/g, ' ');
  return w.charAt(0).toUpperCase() + w.slice(1);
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
        {testName(t)}
      </span>
      <span role="cell" className="muted">
        {plainApiText(what, [t.studyId])}
      </span>
      <span role="cell" className="mono small" title={provenanceTitle(t.provenance)}>
        {res}
        <StaleTag provenance={t.provenance} />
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
      <p>
        {result.passed} of {result.total} tests pass
      </p>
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

function Actions({ result, spec, onRetest, busy }: { result: HypothesisResult; spec: HypothesisSpec; onRetest: () => void; busy: boolean }) {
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
        <button type="button" className="lab-action primary" onClick={() => void addToWorkspace()}>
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
      <button type="button" className="lab-action" onClick={onRetest} disabled={busy}>
        Re-test now
        <span className="small">runs the battery again with the current settings</span>
      </button>
      <button type="button" className="lab-action" onClick={() => void copy(hypothesisPython(result), 'Copied the full analysis as Python.')}>
        Copy the full analysis as Python
      </button>
      <button type="button" className="lab-action" onClick={() => void copy(window.location.origin + labHref(spec.claim), 'Copied a link that reruns this claim.')}>
        Copy a link to this test
      </button>
      <div className="lab-blink">
        <span className="lab-label">Share as Blink</span>
        {result.blinkUrl ? (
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

// ---------- editable spec chips ----------

function SpecChips({
  spec,
  instruments,
  symbol,
  editing,
  onEdit,
  onChange,
}: {
  spec: HypothesisSpec;
  instruments: Instrument[];
  symbol: (id: string) => string;
  editing: ChipKey | null;
  onEdit: (k: ChipKey | null) => void;
  onChange: (s: HypothesisSpec) => void;
}) {
  const chips = specChips(spec, symbol);
  return (
    <div className="lab-chips">
      <span className="dim small">Understood as</span>
      {chips.map((c) => (
        <span key={c.key} className="chip-wrap">
          <button
            type="button"
            className="spec-chip"
            aria-expanded={editing === c.key}
            aria-haspopup="dialog"
            onClick={() => onEdit(editing === c.key ? null : c.key)}
          >
            <span className="dim">{c.label}</span> {c.value}
          </button>
          {editing === c.key && (
            <ChipEditor k={c.key} spec={spec} instruments={instruments} onChange={onChange} onClose={() => onEdit(null)} />
          )}
        </span>
      ))}
      <span className="dim small">· click any to change</span>
    </div>
  );
}

function ChipEditor({
  k,
  spec,
  instruments,
  onChange,
  onClose,
}: {
  k: ChipKey;
  spec: HypothesisSpec;
  instruments: Instrument[];
  onChange: (s: HypothesisSpec) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('select, input')?.focus();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);
  const inst = (value: string, set: (id: string) => void, label: string) => (
    <label>
      {label}
      <select name="instrument" value={value} onChange={(e) => set(e.target.value)}>
        {!instruments.some((i) => i.id === value) && <option value={value}>{value}</option>}
        {instruments.map((i) => (
          <option key={i.id} value={i.id}>
            {i.symbol}
          </option>
        ))}
      </select>
    </label>
  );
  const day = (iso: string) => iso.slice(0, 10);
  return (
    <div
      ref={ref}
      className="chip-editor"
      role="dialog"
      aria-label="Change"
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Enter') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      {k === 'cause' && (
        <>
          {inst(spec.cause.instrumentId, (id) => onChange({ ...spec, cause: { ...spec.cause, instrumentId: id } }), 'Instrument')}
          <label>
            Transform
            <select name="causeTransform" value={spec.cause.transform} onChange={(e) => onChange({ ...spec, cause: { ...spec.cause, transform: e.target.value as HypothesisSpec['cause']['transform'] } })}>
              {CAUSE_TRANSFORMS.map((t) => (
                <option key={t} value={t}>
                  {TRANSFORM_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {k === 'effect' && (
        <>
          {inst(spec.effect.instrumentId, (id) => onChange({ ...spec, effect: { ...spec.effect, instrumentId: id } }), 'Instrument')}
          <label>
            Transform
            <select name="effectTransform" value={spec.effect.transform} onChange={(e) => onChange({ ...spec, effect: { ...spec.effect, transform: e.target.value as HypothesisSpec['effect']['transform'] } })}>
              {EFFECT_TRANSFORMS.map((t) => (
                <option key={t} value={t}>
                  {TRANSFORM_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Horizon
            <input name="horizon" value={spec.effect.horizon ?? ''} maxLength={40} onChange={(e) => onChange({ ...spec, effect: { ...spec.effect, horizon: e.target.value } })} />
          </label>
        </>
      )}
      {k === 'direction' && (
        <label>
          Direction
          <select name="direction" value={spec.direction} onChange={(e) => onChange({ ...spec, direction: e.target.value as HypothesisSpec['direction'] })}>
            {DIRECTIONS.map((d) => (
              <option key={d} value={d}>
                {DIRECTION_LABEL[d]}
              </option>
            ))}
          </select>
        </label>
      )}
      {k === 'sample' && (
        <>
          <label>
            From
            <input name="sampleFrom" type="date" value={day(spec.sample.from)} max={day(spec.sample.to)} onChange={(e) => e.target.value && onChange({ ...spec, sample: { ...spec.sample, from: `${e.target.value}T00:00:00Z` } })} />
          </label>
          <label>
            To
            <input name="sampleTo" type="date" value={day(spec.sample.to)} min={day(spec.sample.from)} onChange={(e) => e.target.value && onChange({ ...spec, sample: { ...spec.sample, to: `${e.target.value}T00:00:00Z` } })} />
          </label>
          <label>
            Frequency
            <select name="sampleFreq" value={spec.sample.freq} onChange={(e) => onChange({ ...spec, sample: { ...spec.sample, freq: e.target.value as HypothesisSpec['sample']['freq'] } })}>
              {FREQS.map((f) => (
                <option key={f} value={f}>
                  {FREQ_LABEL[f]}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {k === 'alpha' && (
        <label>
          Significance
          <select name="alpha" value={String(spec.alpha)} onChange={(e) => onChange({ ...spec, alpha: Number(e.target.value) })}>
            {[0.01, 0.05, 0.1].map((a) => (
              <option key={a} value={a}>
                {a * 100}%, FDR-adjusted
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="button" className="btn-ghost" onClick={onClose}>
        Done
      </button>
    </div>
  );
}
