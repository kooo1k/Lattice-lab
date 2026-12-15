'use client';

// Workbench toolbar (v2): the model as one formula field (y ~ terms, a colour square per variable, + Add term), the
// estimation and regime dropdowns, the run time and Run. Every control is 32 px high with the same border.
import { DYNAMICS, type DynamicsId } from '@/lib/riskStudies';
import type { Instrument } from '@contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { estimationLabel, LAGS, regimeLabel, REGIME_SOURCES, termColor, windowWords, WINDOWS, Y_COLOR, type Estimation, type RegimeSettings } from '@/lib/model';
import { ASSET_CLASS_WORDS, displaySymbol } from '@/lib/variables';
import { NEEDS_ENGINE } from '@/lib/engineMode';
import type { FormulaTerm } from '@/lib/workspace';
import { CustomSeries, type CustomSeriesActions } from './CustomSeries';
import { VariablePicker } from './VariablePicker';
import { useEngineOffline } from './EngineBoundary';

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Focus goes back to the button that opened the popover, not to the page.
      if (ref.current?.contains(document.activeElement)) ref.current.querySelector<HTMLButtonElement>('button')?.focus();
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  /** Close from inside the popover (Esc in its search field) and give focus back to its opening button. */
  const closeToOpener = () => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    setOpen(false);
  };
  return { open, setOpen, ref, closeToOpener };
}

const Chevron = () => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true" className="chev">
    <path d="M6 9l6 6 6-6" />
  </svg>
);

function Dropdown({ label, title, children }: { label: string; title: string; children: (close: () => void) => ReactNode }) {
  const { open, setOpen, ref } = usePopover();
  return (
    <div className="wb-pop-wrap" ref={ref}>
      <button type="button" className="wb-ctl" aria-haspopup="dialog" aria-expanded={open} title={title} onClick={() => setOpen((o) => !o)}>
        {label}
        <Chevron />
      </button>
      {open && (
        <div className="wb-pop" role="dialog" aria-label={title}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** One variable in the formula: a colour square and its name; click to change it. */
function Term({
  id,
  color,
  role,
  instruments,
  exclude,
  onChange,
  onRemove,
}: {
  id: string;
  color: string;
  role: string;
  instruments: readonly Instrument[];
  exclude: readonly string[];
  onChange?: (id: string) => void;
  onRemove?: () => void;
}) {
  const { open, setOpen, ref, closeToOpener } = usePopover();
  const inst = instruments.find((i) => i.id === id);
  const name = displaySymbol(inst?.symbol ?? id);
  return (
    <span className="wb-term-wrap" ref={ref}>
      <button
        type="button"
        className="wb-term"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${role}: ${inst?.name ?? id}${onChange ? '. Click to change.' : ''}`}
        onClick={() => onChange && setOpen((o) => !o)}
      >
        <span className="sq" style={{ background: color }} aria-hidden="true" />
        {name}
      </button>
      {onRemove && (
        <button type="button" className="wb-term-x" aria-label={`Remove ${name} from the model`} title="Remove from the model" onClick={onRemove}>
          ×
        </button>
      )}
      {open && onChange && (
        <div className="wb-pop" role="dialog" aria-label={`Change ${role}`}>
          <div className="wb-pop-title">Change {role.toLowerCase()}</div>
          <VariablePicker
            instruments={instruments}
            exclude={exclude}
            onPick={(i) => {
              onChange(i.id);
              setOpen(false);
            }}
            onClose={closeToOpener}
          />
        </div>
      )}
    </span>
  );
}

/** Macro series offered as one-click terms (any the API lists in these classes, the funding series included). */
const MACRO_CLASSES = new Set(['rate', 'liquidity', 'fx']);

function AddTerm({
  instruments,
  exclude,
  onAdd,
  custom,
  customOnly = false,
}: {
  instruments: readonly Instrument[];
  exclude: readonly string[];
  onAdd: (inst: Instrument) => void;
  custom?: CustomSeriesActions;
  /** A fixed model takes custom terms only: no series picker. */
  customOnly?: boolean;
}) {
  const { open, setOpen, ref, closeToOpener } = usePopover();
  const macroTerms = instruments.filter((i) => MACRO_CLASSES.has(i.assetClass) && !exclude.includes(i.id));
  return (
    <span className="wb-add-wrap" ref={ref}>
      <button type="button" className="wb-add" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        + Add term
      </button>
      {open && (
        <div className="wb-pop wb-pop-right" role="dialog" aria-label="Add a term">
          <div className="wb-pop-title">Add a term</div>
          {!customOnly && <p className="wb-pop-note">The term is charted beside the others; analyses use the first term as the driver.</p>}
          {!customOnly && macroTerms.length > 0 && (
            <div className="wb-quick" role="group" aria-label="Rates, funding and liquidity">
              <span className="wb-quick-k">Rates, funding and liquidity</span>
              {macroTerms.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  className="wb-chip"
                  title={`${i.name} · ${ASSET_CLASS_WORDS[i.assetClass] ?? i.assetClass}`}
                  onClick={() => {
                    onAdd(i);
                    setOpen(false);
                  }}
                >
                  {displaySymbol(i.symbol)}
                </button>
              ))}
            </div>
          )}
          {!customOnly && (
            <VariablePicker
              instruments={instruments}
              exclude={exclude}
              onPick={(i) => {
                onAdd(i);
                setOpen(false);
              }}
              onClose={closeToOpener}
            />
          )}
          {custom && <CustomSeries {...custom} onDone={() => setOpen(false)} />}
        </div>
      )}
    </span>
  );
}

/** A custom term in the model line: its name, its formula on hover, and a way to remove it. */
function FormulaChip({ term, color, onRemove }: { term: FormulaTerm; color: string; onRemove?: () => void }) {
  return (
    <span className="wb-term-wrap">
      <span className="wb-term wb-term-static" title={`Custom term: ${term.label} = ${term.formula}`}>
        <span className="sq" style={{ background: color }} aria-hidden="true" />
        {term.label}
      </span>
      {onRemove && (
        <button type="button" className="wb-term-x" aria-label={`Remove ${term.label} from the model`} title="Remove from the model" onClick={onRemove}>
          ×
        </button>
      )}
    </span>
  );
}

export function Workbench({
  instruments,
  y,
  x,
  terms,
  estimation,
  regimes,
  canShade,
  onY,
  onX,
  onAddTerm,
  onRemoveTerm,
  onParams,
  onShade,
  onAnalysis,
  dynamics,
  onDynamics,
  status,
  ranIn,
  running,
  onRun,
  fixedModel,
  share,
  custom,
  formulaTerms = [],
  onRemoveFormulaTerm,
}: {
  instruments: readonly Instrument[];
  y: string | null;
  x: string | null;
  terms: readonly string[];
  estimation: Estimation;
  regimes: RegimeSettings;
  canShade: boolean;
  onY: (id: string) => void;
  onX: (id: string) => void;
  onAddTerm: (inst: Instrument) => void;
  onRemoveTerm: (id: string) => void;
  onParams: (set: { window?: string; maxlags?: number; state?: string }) => void;
  onShade: (on: boolean) => void;
  onAnalysis: () => void;
  /** Kalman beta, VAR impulse responses and common factors: which are on, which the API offers, the factor group. */
  dynamics?: { on: ReadonlySet<string>; available: ReadonlySet<string>; group: string; groups: readonly { id: string; label: string }[] };
  onDynamics?: (change: { id?: DynamicsId; on?: boolean; group?: string }) => void;
  /** Failures, save state and reset, shown before the run time. */
  status?: ReactNode;
  ranIn: number | null;
  running: boolean;
  onRun: () => void;
  /** Link to open the current model's inputs in the Lab. */
  share?: ReactNode;
  /** Model settings › Add term › Custom series: check a formula with the API and chart it. */
  custom?: CustomSeriesActions;
  /** Custom formula terms in the model, after its other terms. */
  formulaTerms?: readonly FormulaTerm[];
  onRemoveFormulaTerm?: (id: string) => void;
  /** A workspace's fixed model (the Weekend gap starter), fitted live: its names, read-only, and a way to fit your own. */
  fixedModel?: { y: string; terms: string[]; onLeave: () => void };
}) {
  const offline = useEngineOffline();
  const inModel = [y, x, ...terms].filter((v): v is string => !!v);
  return (
    <div className="wb" role="toolbar" aria-label="Model">
      <fieldset className="engine-fields" disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
      {fixedModel ? (
      <div className="wb-model" aria-label="Workspace model">
        <span className="wb-label">Model</span>
        <span className="wb-term wb-term-static">
          <span className="sq" style={{ background: Y_COLOR }} aria-hidden="true" />
          {fixedModel.y}
        </span>
        <span className="wb-op" aria-label="explained by">
          ~
        </span>
        {fixedModel.terms.map((t, i) => (
          <span key={t} className="wb-term-group">
            {i > 0 && <span className="wb-op">+</span>}
            <span className="wb-term wb-term-static">
              <span className="sq" style={{ background: termColor(i) }} aria-hidden="true" />
              {t}
            </span>
          </span>
        ))}
        {formulaTerms.map((t, i) => (
          <span key={t.id} className="wb-term-group">
            <span className="wb-op">+</span>
            <FormulaChip term={t} color={termColor(fixedModel.terms.length + i)} onRemove={onRemoveFormulaTerm && (() => onRemoveFormulaTerm(t.id))} />
          </span>
        ))}
        {custom && <AddTerm instruments={instruments} exclude={inModel} onAdd={() => undefined} custom={custom} customOnly />}
        <button type="button" className="wb-add" onClick={fixedModel.onLeave} title="Leave this model and fit outcome ~ driver from this workspace's series">
          Fit your own model
        </button>
      </div>
      ) : (
      <div className="wb-model">
        <span className="wb-label">Model</span>
        {y ? <Term id={y} color={Y_COLOR} role="Outcome" instruments={instruments} exclude={inModel} onChange={onY} /> : <span className="dim">no outcome</span>}
        <span className="wb-op" aria-label="explained by">
          ~
        </span>
        {x ? <Term id={x} color={termColor(0)} role="Driver" instruments={instruments} exclude={inModel} onChange={onX} /> : <span className="dim">no driver</span>}
        {terms.map((t, i) => (
          <span key={t} className="wb-term-group">
            <span className="wb-op">+</span>
            <Term id={t} color={termColor(i + 1)} role="Term" instruments={instruments} exclude={inModel} onRemove={() => onRemoveTerm(t)} />
          </span>
        ))}
        {formulaTerms.map((t, i) => (
          <span key={t.id} className="wb-term-group">
            <span className="wb-op">+</span>
            <FormulaChip term={t} color={termColor(terms.length + 1 + i)} onRemove={onRemoveFormulaTerm && (() => onRemoveFormulaTerm(t.id))} />
          </span>
        ))}
        <AddTerm instruments={instruments} exclude={inModel} onAdd={onAddTerm} custom={custom} />
      </div>
      )}

      <Dropdown label={estimationLabel(estimation)} title="Estimation settings">
        {(close) => (
          <div className="wb-form">
            <div className="wb-pop-title">Estimation</div>
            <label>
              <span>Rolling window</span>
              <select name="window"
                value={estimation.window ?? ''}
                disabled={estimation.window == null}
                onChange={(e) => {
                  onParams({ window: e.target.value });
                  close();
                }}
              >
                {estimation.window == null && <option value="">No rolling analysis</option>}
                {WINDOWS.map((w) => (
                  <option key={w} value={w}>
                    {windowWords(w)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Lags tested</span>
              <select name="lags"
                value={estimation.lags ?? ''}
                disabled={estimation.lags == null}
                onChange={(e) => {
                  onParams({ maxlags: Number(e.target.value) });
                  close();
                }}
              >
                {estimation.lags == null && <option value="">No lag-based test</option>}
                {LAGS.map((l) => (
                  <option key={l} value={l}>
                    up to {l}
                  </option>
                ))}
              </select>
            </label>
            <p className="wb-pop-note">Applies to every analysis that uses it; they rerun at once. The method is in each result’s Prove tab.</p>
          </div>
        )}
      </Dropdown>

      <Dropdown label={regimeLabel(regimes)} title="Regime settings">
        {() => (
          <div className="wb-form">
            <div className="wb-pop-title">Regimes</div>
            <label className="wb-check">
              <input name="regimeShading" type="checkbox" checked={regimes.shaded} disabled={!canShade && !regimes.shaded} onChange={(e) => onShade(e.target.checked)} />
              <span>Shade calm and stressed periods on every pane</span>
            </label>
            <fieldset disabled={regimes.source == null}>
              <legend>How regimes are found</legend>
              {REGIME_SOURCES.map((s) => (
                <label key={s.id} className="wb-check">
                  <input type="radio" name="regime-source" checked={regimes.source === s.id} onChange={() => onParams({ state: s.id })} />
                  <span>{s.label}</span>
                </label>
              ))}
              {regimes.source == null && <p className="wb-pop-note">No regime analysis in this workspace yet.</p>}
            </fieldset>
          </div>
        )}
      </Dropdown>

      {dynamics && onDynamics && !fixedModel && dynamics.available.size > 0 && (
        <Dropdown label={dynamics.on.size ? `Dynamics · ${dynamics.on.size}` : 'Dynamics'} title="Time-varying beta, impulse responses and common factors">
          {() => (
            <div className="wb-form">
              <div className="wb-pop-title">Dynamics</div>
              {DYNAMICS.filter((d) => dynamics.available.has(d.id)).map((d) => (
                <label key={d.id} className="wb-check">
                  <input name={d.id} type="checkbox" checked={dynamics.on.has(d.id)} onChange={(e) => onDynamics({ id: d.id, on: e.target.checked })} />
                  <span>
                    {d.label} <span className="dim">· {d.note}</span>
                  </span>
                </label>
              ))}
              {dynamics.available.has('pca_factors') && (
                <label>
                  <span>Factor group</span>
                  <select name="factorGroup" value={dynamics.group} onChange={(e) => onDynamics({ group: e.target.value })}>
                    {dynamics.groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <p className="wb-pop-note">The beta and the responses use this model&rsquo;s outcome and driver, and follow them when they change; the factors use the group chosen here.</p>
            </div>
          )}
        </Dropdown>
      )}

      <button type="button" className="wb-ctl" onClick={onAnalysis} aria-haspopup="dialog">
        + Analysis
      </button>

      <div className="wb-right">
        {share}
        {status}
        <span className="wb-ran" aria-live="polite">
          {running ? 'Running…' : ranIn != null ? `Ran in ${ranIn < 10 ? ranIn.toFixed(2) : Math.round(ranIn)} s` : ''}
        </span>
        <button type="button" className="wb-run" onClick={onRun} disabled={running}>
          Run
        </button>
      </div>
      </fieldset>
    </div>
  );
}
