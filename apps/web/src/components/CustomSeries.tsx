'use client';

import { useState, type FormEvent } from 'react';
import { api, describeError, type RunRequest } from '@/lib/api';
import type { CustomTerm } from '@/lib/modelFit';
import { plainError } from '@/lib/provenance';
import { Term } from './Term';

export function CustomSeries({ request, terms, workspaceId, onAdd, onRemove }: {
  request: RunRequest | null;
  terms: readonly CustomTerm[];
  workspaceId: string;
  onAdd: (term: CustomTerm) => void;
  onRemove: (id: string) => void;
}) {
  const [label, setLabel] = useState('');
  const [expression, setExpression] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ term: CustomTerm; count: number; unit: string; request: RunRequest } | null>(null);

  async function check(event: FormEvent) {
    event.preventDefault();
    if (!request || !expression.trim()) return;
    setBusy(true);
    setError('');
    setPreview(null);
    try {
      const term = { id: `custom_${crypto.randomUUID()}`, label: label.trim() || 'Custom series', formula: expression.trim() };
      if (terms.some((item) => item.formula === term.formula)) throw new Error('This formula is already in the model.');
      const result = await api.runStudy({ studyId: 'formula_series', range: request.range, workspaceId,
        params: { expression: term.formula, name: term.label } });
      if (result.payload.kind !== 'pane' || !result.payload.lines[0]?.points.length) {
        throw new Error(result.refusal?.reason ?? 'The formula did not produce any values in this sample.');
      }
      setPreview({ term, count: result.payload.lines[0].points.length, unit: String(result.params.unit), request });
    } catch (err) {
      setError(plainError(describeError(err)));
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    if (!preview || preview.request !== request || !request) return;
    setBusy(true);
    setError('');
    try {
      const modelTerms = JSON.parse(String(request.params.terms));
      const result = await api.runStudy({ ...request, workspaceId, params: {
        ...request.params, terms: JSON.stringify([...modelTerms, preview.term]),
      } });
      if (result.payload.kind !== 'model') throw new Error(result.refusal?.reason ?? 'The model could not use this formula.');
      onAdd(preview.term);
      setPreview(null);
      setLabel('');
      setExpression('');
    } catch (err) {
      setError(plainError(describeError(err)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="custom-series" aria-label="Custom series">
      <h3><Term k="customSeries">Custom series</Term></h3>
      {!!terms.length && <ul className="custom-terms">
        {terms.map((term) => <li key={term.id}>
          <span><b>{term.label}</b> <code>{term.formula}</code></span>
          <button type="button" className="wb-link" onClick={() => onRemove(term.id)} aria-label={`Remove ${term.label}`}>Remove</button>
        </li>)}
      </ul>}
      <form onSubmit={check}>
        <label>Series name <input name="seriesName" value={label} placeholder="Lagged SOL spread" maxLength={120}
          onChange={(e) => { setLabel(e.target.value); setPreview(null); }} disabled={busy} /></label>
        <label>Formula <input name="expression" value={expression} placeholder="btc_ret - 0.5 * lag(sol_ret, 1)"
          aria-describedby="formula-help" autoComplete="off" spellCheck={false} maxLength={1024}
          onChange={(e) => { setExpression(e.target.value); setPreview(null); setError(''); }} disabled={busy} /></label>
        <p id="formula-help" className="dim small">Use series IDs, arithmetic, <Term k="formulaLag">lags</Term> and trailing windows such as <code>rolling_mean(sol_ret, 7)</code>.</p>
        <div className="custom-actions">
          <button type="submit" className="quiet-button" disabled={busy || !request || !expression.trim() || terms.length >= 8}>Check formula</button>
          {preview && preview.request === request && <>
            <span role="status" className="dim small">{preview.count} values · {preview.unit === '1' ? 'unitless' : preview.unit}</span>
            <button type="button" className="btn-primary" onClick={() => void add()} disabled={busy}>Add regressor</button>
          </>}
          {busy && <span role="status" className="dim small">Checking…</span>}
        </div>
      </form>
      {error && <p role="alert" className="custom-error">{error}</p>}
    </section>
  );
}
