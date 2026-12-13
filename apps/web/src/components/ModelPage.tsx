'use client';

// Shared pieces of the Workstation model page (ModelWorkspace): the verdict pill, Copy as Python, the relationship
// header of the charts view, and the page's "data as of" line. Every number is the API's.
import type { ModelPayload, StudyResult } from '@contracts';
import { useState } from 'react';
import { VERDICT } from '@/lib/format';
import { firstRegressor } from '@/lib/modelFit';
import { formatClock, formatDay } from '@/lib/time';

export function verdictPill(v: StudyResult['verdict'], extra = '') {
  const x = v ? VERDICT[v] : null;
  if (!x) return null;
  return <span className={`pill ${x.tone === 'pos' ? 'pill-sig' : x.tone === 'warn' ? 'pill-warn' : x.tone === 'neg' ? 'pill-neg' : 'pill-ns'}${extra}`}>{x.label}</span>;
}

/** The newest data time behind a result, for the page's "updated" line. */
export function asOfOf(r: StudyResult | null): string | null {
  const t = (r?.provenance ?? []).map((p) => p.asOf).filter(Boolean).sort();
  return t.length ? t[t.length - 1] : null;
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

export function updatedLine(r: StudyResult | null): string {
  const t = asOfOf(r);
  return t ? `Data as of ${formatDay(t, false)} ${formatClock(t)}` : '';
}
