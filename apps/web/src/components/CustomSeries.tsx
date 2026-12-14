'use client';

// "Custom series" in Model settings › Add term: a name and a formula, checked by the API's formula_series study over the
// workspace's range. The answer is worded here (lib/formula); the API parses and computes. A checked series can be
// charted as its own pane.
import type { StudyResult } from '@contracts';
import { useState } from 'react';
import { formulaError, formulaSummary } from '@/lib/formula';
import { formatDay } from '@/lib/time';

export interface CustomSeriesActions {
  /** Run the formula through the API over the workspace's range (not recorded in the ledger). */
  check: (expression: string, name: string) => Promise<StudyResult>;
  /** Chart the checked formula as a pane. */
  onChart: (expression: string, name: string) => void;
  /** Fit the checked formula as a model term under its name. Absent when the model takes no more custom terms. */
  onAddTerm?: (expression: string, name: string) => void;
}

type Check = { status: 'idle' } | { status: 'checking' } | { status: 'error'; error: string } | { status: 'ok'; result: StudyResult; expression: string; name: string };

export function CustomSeries({ check, onChart, onAddTerm, onDone }: CustomSeriesActions & { onDone: () => void }) {
  const [name, setName] = useState('');
  const [expression, setExpression] = useState('');
  const [state, setState] = useState<Check>({ status: 'idle' });
  const label = name.trim() || 'Custom series';
  const run = () => {
    const expr = expression.trim();
    if (!expr) return;
    setState({ status: 'checking' });
    check(expr, label)
      .then((result) => setState({ status: 'ok', result, expression: expr, name: label }))
      .catch((e: unknown) => setState({ status: 'error', error: formulaError(e) }));
  };
  const summary = state.status === 'ok' ? formulaSummary(state.result) : null;
  // A check is stale once the formula or the name changes.
  const current = state.status === 'ok' && state.expression === expression.trim() && state.name === label;

  return (
    <form
      className="cs"
      aria-label="Custom series"
      onSubmit={(e) => {
        e.preventDefault();
        run();
      }}
    >
      <div className="wb-quick-k">Custom series</div>
      <label className="cs-field">
        <span>Name</span>
        <input name="customName" value={name} onChange={(e) => setName(e.target.value)} placeholder="Custom series" maxLength={60} autoComplete="off" />
      </label>
      <label className="cs-field">
        <span>Formula</span>
        <input
          name="customFormula"
          className="mono"
          value={expression}
          onChange={(e) => setExpression(e.target.value)}
          placeholder="btc_ret - 0.5 * lag(sol_ret, 1)"
          spellCheck={false}
          autoComplete="off"
          aria-describedby="cs-help"
        />
      </label>
      <p id="cs-help" className="cs-help">
        Series names from the search; _ret for daily returns, _change for daily changes. + - * /, brackets, lag(x, n), rolling_mean, rolling_sum,
        rolling_std, rolling_min, rolling_max (x, n).
      </p>
      <div className="cs-actions">
        <button type="submit" className="wb-ctl" disabled={!expression.trim() || state.status === 'checking'}>
          {state.status === 'checking' ? 'Checking…' : 'Check'}
        </button>
        {current && summary && !summary.empty && (
          <button
            type="button"
            className="wb-ctl"
            onClick={() => {
              onChart(state.expression, state.name);
              onDone();
            }}
          >
            Chart it
          </button>
        )}
        {current && summary && !summary.empty && onAddTerm && (
          <button
            type="button"
            className="wb-run"
            onClick={() => {
              onAddTerm(state.expression, state.name);
              onDone();
            }}
          >
            Add as a term
          </button>
        )}
      </div>
      <div role="status" className="cs-status">
        {state.status === 'error' && <p className="cs-error">{state.error}</p>}
        {state.status === 'ok' && summary && (
          <p className={summary.empty ? 'cs-error' : 'cs-ok'}>
            {summary.empty
              ? summary.empty
              : `${summary.count} values${summary.unit ? ` in ${summary.unit}` : ''}, ${formatDay(summary.from!)} – ${formatDay(summary.to!)}.`}
          </p>
        )}
        {current && summary && !summary.empty && (
          <p className="cs-note">
            {onAddTerm
              ? 'Add it as a term to fit it in the model under its name, or chart it as its own pane.'
              : 'Chart it as its own pane. The model already has the most custom terms it takes.'}
          </p>
        )}
      </div>
    </form>
  );
}
