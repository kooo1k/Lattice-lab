'use client';

// Macro liquidity: the answer card, the coefficient plot and the lag card, from the macro model fit and the
// workspace's Granger test. Every number is the API's; the page only picks, formats and places it.
import type { ModelPayload, StudyResult } from '@contracts';
import { useEffect, useState } from 'react';
import { api, type MacroEvent } from '@/lib/api';
import { fmtNum, fmtP, verdictInfo } from '@/lib/format';
import { ALPHA, fmtQ } from '@/lib/ledger';
import { coefDigits, diagnostic, signed, termLabel } from '@/lib/modelFit';
import { SOURCE_LABEL } from '@/lib/provenance';
import { formatClock, formatDay } from '@/lib/time';
import { seriesMetadata } from '@/lib/units';
import { verdictPill } from './ModelPage';
import { evidenceOf, noteText, Stats, verdictTone, WarnIcon } from './ModelWorkspace';

import { Term } from './Term';
type Coef = ModelPayload['coefficients'][number];

/** The regressors' coefficients (no intercept), each with its BH q from the result's stats when the API sends one. */
export function drivers(result: StudyResult, p: ModelPayload): { c: Coef; name: string; q: number | null; unit: string | null }[] {
  const meta = seriesMetadata(result);
  const yUnit = typeof result.params?.y === 'string' ? meta[result.params.y]?.unit : undefined;
  const regs = new Set(p.spec.terms.filter((t) => t.role === 'regressor' || !t.role).map((t) => t.id));
  return p.coefficients
    .filter((c) => regs.has(c.term))
    .map((c) => {
      const st = result.stats.find((s) => s.name === c.label);
      const xUnit = meta[c.term]?.unit;
      return { c, name: termLabel(c.label), q: typeof st?.q === 'number' ? st.q : null, unit: yUnit && xUnit ? `${yUnit} per ${xUnit}` : null };
    });
}

/** The model's break test (the one the verdict uses), with the break date the API reports in its detail. */
export function modelBreak(result: StudyResult, p: ModelPayload): { label: string; p: number | null; pass: boolean | null; date: string | null } | null {
  const id = typeof result.params?.breakTestUsedForVerdict === 'string' ? result.params.breakTestUsedForVerdict : 'bai_perron';
  const d = diagnostic(p, id);
  if (!d) return null;
  const m = d.detail.match(/\d{4}-\d{2}-\d{2}/);
  return { label: d.label, p: d.p, pass: d.pass, date: m ? m[0] : null };
}

const ci = (lo: number | null | undefined, hi: number | null | undefined, d = 2) => (lo != null && hi != null ? `[${signed(lo, d)}, ${signed(hi, d)}]` : '');
const pct = (v: number | null | undefined, d = 0) => (v == null || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`);

export function MacroAnswerCard({ result, p, unitWord }: { result: StudyResult; p: ModelPayload; unitWord: [string, string] }) {
  const [more, setMore] = useState(false);
  const rows = drivers(result, p);
  const vi = verdictInfo(result.verdict);
  const ident = result.method?.assumptions?.find((a) => /identifiable design|collinear/i.test(a.name));
  const collinear = ident && ident.ok === false ? ident.detail : null;
  const wf = p.walkForward;
  const wfDiag = diagnostic(p, 'walk_forward');
  const brk = modelBreak(result, p);
  const note = evidenceOf(result);
  const check = note?.closestCheck ?? null;
  const short = note ? noteText(note, false) : '';
  const long = note ? noteText(note, more && !!check) : '';
  const hasMore = !!note && (!!check || note.additionalObservations != null || note.sampleSize != null || long !== short);
  const strength = (q: number | null, pv: number) => ((q ?? pv) < ALPHA ? 'significant' : 'not significant');
  return (
    <section className={`card mw-answer tone-${verdictTone(result.verdict)}`} aria-label="Answer">
      <div className="mw-ans-top">
        {vi && <p className="mw-verdict">{vi.label}</p>}
        <ul className="mw-ans-lines">
          {rows.map(({ c, name, q }) => (
            <li key={c.term}>
              {name}: {c.estimate >= 0 ? 'positive' : 'negative'}, {strength(q, c.p)} · β {signed(c.estimate, coefDigits(c.ciLow, c.ciHigh))} {ci(c.ciLow, c.ciHigh, coefDigits(c.ciLow, c.ciHigh))}
              {q != null && <> · q {fmtQ(q)}</>}
            </li>
          ))}
        </ul>
      </div>
      <div className={`mw-ans-cols${wf.rate == null ? ' mw-ans-one' : ''}`}>
        <div>
          <h3>Which drivers hold up?</h3>
          <table className="mw-drivers">
            <thead>
              <tr>
                <th>Driver</th>
                <th className="n">
                  <Term k="beta">β</Term>
                </th>
                <th className="n">95% interval</th>
                <th className="n">
                  <Term k="p">p</Term>
                </th>
                <th className="n">q</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ c, name, q, unit }) => (
                <tr key={c.term}>
                  <th title={c.label}>{name}</th>
                  <td className="n mono" title={unit ?? undefined}>
                    {signed(c.estimate, coefDigits(c.ciLow, c.ciHigh))}
                  </td>
                  <td className="n mono">{ci(c.ciLow, c.ciHigh, coefDigits(c.ciLow, c.ciHigh))}</td>
                  <td className="n mono">{fmtP(c.p)}</td>
                  <td className="n mono">{q != null ? fmtQ(q) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {collinear && (
            <p className="mw-ans-line mw-collinear">
              <WarnIcon />
              <span>
                <b>{ident?.name}:</b> {collinear}
              </span>
            </p>
          )}
        </div>
        {wf.rate != null && (
          <div>
            <h3>
              Does it hold <Term k="walkForward">out of sample</Term>?
            </h3>
            <p className="mw-key" title={wfDiag?.detail}>
              <span className="mw-key-k">{(wfDiag?.label ?? 'walk-forward').toLowerCase()} hit rate</span> {pct(wf.rate)}
            </p>
            <p className="mw-key-ci">95% interval {wf.ciLow != null && wf.ciHigh != null ? `[${pct(wf.ciLow)}, ${pct(wf.ciHigh)}]` : '—'}</p>
            <Stats
              rows={[
                ['p', fmtP(wf.p)],
                [`held-out ${unitWord[1]}`, String(wf.points.length)],
              ]}
            />
          </div>
        )}
      </div>
      {(brk || note) && (
        <div className="mw-ans-foot">
          {brk && (
            <p className="mw-ans-line">
              {brk.pass === false ? <WarnIcon /> : null}
              <span>
                {brk.pass === false ? (
                  <>
                    <b>Unstable:</b> the relationship changed{brk.date ? ` on ${formatDay(brk.date, false)}` : ''} ({brk.label}, p {fmtP(brk.p)})
                  </>
                ) : (
                  <span className="dim">
                    {brk.label}: no break at 5%{brk.date ? `; best single break ${formatDay(brk.date, false)}` : ''}, p {fmtP(brk.p)}
                  </span>
                )}
              </span>
            </p>
          )}
          {note && (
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
                  {note.additionalObservations != null && <span> More data needed: {String(note.additionalObservations)} {unitWord[1]}.</span>}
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
          )}
        </div>
      )}
    </section>
  );
}

/** One row per driver, each on its own scale centred on zero (the drivers are in different units), with the HAC
 * 95% interval as a line and the estimate as a dot. */
export function CoefficientPlot({ result, p }: { result: StudyResult; p: ModelPayload }) {
  const rows = drivers(result, p);
  if (!rows.length) return <p className="dim">The fit returned no driver coefficients.</p>;
  const W = 300;
  const pad = 14;
  return (
    <div className="mw-coefs">
      {rows.map(({ c, name, q, unit }) => {
        const ext = Math.max(Math.abs(c.ciLow), Math.abs(c.ciHigh), Math.abs(c.estimate), 1e-9) * 1.15;
        const sx = (v: number) => pad + ((v + ext) / (2 * ext)) * (W - 2 * pad);
        const sig = (q ?? c.p) < ALPHA;
        return (
          <div key={c.term} className="mw-coef-row">
            <div className="mw-coef-name">
              <span title={c.label}>{name}</span>
              <span className="dim">
                β {signed(c.estimate, coefDigits(c.ciLow, c.ciHigh))} {ci(c.ciLow, c.ciHigh, coefDigits(c.ciLow, c.ciHigh))}
                {unit ? ` · ${unit}` : ''}
              </span>
            </div>
            <svg viewBox={`0 0 ${W} 34`} preserveAspectRatio="none" width="100%" height="34" role="img" aria-label={`${name}: β ${signed(c.estimate, coefDigits(c.ciLow, c.ciHigh))}, 95% interval ${ci(c.ciLow, c.ciHigh, coefDigits(c.ciLow, c.ciHigh))}`}>
              <line x1={sx(0)} x2={sx(0)} y1={2} y2={32} className="mf-zero" />
              <line x1={sx(c.ciLow)} x2={sx(c.ciHigh)} y1={17} y2={17} className={sig ? 'mw-coef-ci sig' : 'mw-coef-ci'} />
              <line x1={sx(c.ciLow)} x2={sx(c.ciLow)} y1={12} y2={22} className={sig ? 'mw-coef-ci sig' : 'mw-coef-ci'} />
              <line x1={sx(c.ciHigh)} x2={sx(c.ciHigh)} y1={12} y2={22} className={sig ? 'mw-coef-ci sig' : 'mw-coef-ci'} />
              <circle cx={sx(c.estimate)} cy={17} r={4.5} className={sig ? 'mw-coef-dot sig' : 'mw-coef-dot'} />
            </svg>
            <div className="mw-coef-axis dim" aria-hidden="true">
              <span>{signed(-ext, coefDigits(ext))}</span>
              <span>0</span>
              <span>{signed(ext, coefDigits(ext))}</span>
            </div>
          </div>
        );
      })}
      <p className="dim small">Each row on its own scale, centred on zero · Newey–West 95% intervals · filled when q &lt; {ALPHA}</p>
    </div>
  );
}

/** The workspace's Granger test: the lag order the API selected and its directional F-test. */
export function LagCard({ granger, xName, yName }: { granger: StudyResult | null | 'loading' | 'error'; xName: string; yName: string }) {
  if (granger === 'loading') return <p className="dim">Running the lag test…</p>;
  if (granger === 'error' || !granger) return <p className="dim">The lag test did not run for this model.</p>;
  if (granger.payload.kind !== 'test') return <p className="dim">The lag test returned no test result.</p>;
  const t = granger.payload;
  const lag = granger.stats.find((s) => /lag/i.test(s.name));
  const question = t.question.replace(/\bX\b/g, xName).replace(/\bY\b/g, yName);
  return (
    <div className="mw-lag">
      <p className="mw-lag-q">
        {question} {verdictPill(t.verdict ?? granger.verdict, ' pill-sm')}
      </p>
      <Stats
        rows={[
          ...(lag ? ([[lag.name, fmtNum(lag.value, 0)]] as [string, string][]) : []),
          [t.statistic.name, fmtNum(t.statistic.value, 2)],
          ['p', fmtP(t.p)],
          ['q', t.q != null ? fmtQ(t.q) : '—'],
        ]}
      />
      {t.note && <p className="dim small">{t.note}</p>}
      {typeof granger.params?.methodName === 'string' && <p className="dim small">{granger.params.methodName}</p>}
    </div>
  );
}

/** The model's series (the API's labels and units, the feed and data time behind each) and the next scheduled macro
 * releases with their release time in New York. */
export function MacroSeries({ result }: { result: StudyResult }) {
  const meta = seriesMetadata(result);
  const [events, setEvents] = useState<MacroEvent[] | null | 'error'>(null);
  const asOf = typeof result.params?.snapshotAt === 'string' ? result.params.snapshotAt : null;
  useEffect(() => {
    let live = true;
    api
      .events(asOf ?? undefined)
      .then((r) => live && setEvents(r.events.filter((e) => e.scheduled || (asOf ? e.timestamp >= asOf : true)).slice(0, 6)))
      .catch(() => live && setEvents('error'));
    return () => {
      live = false;
    };
  }, [asOf]);
  const feedOf = (key: string) => result.provenance.find((pv) => (pv.cleaning ?? []).some((c) => c.detail.startsWith(`${key} `)));
  return (
    <div className="mw-series">
      <h3>Series</h3>
      <table className="mw-kv">
        <thead>
          <tr>
            <th>Series</th>
            <th>Unit</th>
            <th>Source</th>
            <th>Data as of</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(meta).map(([key, m]) => {
            const pv = feedOf(key);
            return (
              <tr key={key}>
                <td>{m.label}</td>
                <td className="mono">{m.unit}</td>
                <td>{pv ? `${SOURCE_LABEL[pv.source] ?? pv.source} · ${pv.endpoint}` : '—'}</td>
                <td className="mono">{pv ? `${formatDay(pv.asOf, false)} ${formatClock(pv.asOf)}` : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <h3>Next macro releases</h3>
      {events === null ? (
        <p className="dim">Loading the release calendar…</p>
      ) : events === 'error' ? (
        <p className="dim">The release calendar did not load.</p>
      ) : events.length ? (
        <table className="mw-kv">
          <thead>
            <tr>
              <th>Release</th>
              <th>Date</th>
              <th>Time (New York)</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id}>
                <td>{e.name}</td>
                <td className="mono">{formatDay(e.timestamp, false)}</td>
                <td className="mono">{e.releaseTimeEt}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="dim">No scheduled release after the data time.</p>
      )}
    </div>
  );
}
