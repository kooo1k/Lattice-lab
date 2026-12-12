'use client';

// Left panel, top (v2): the variables in the model, a variable search with a short suggested list, and the sample
// summary with what cleaning removed and a link to the cleaning log.
import type { Instrument, Provenance, Series } from '@contracts';
import { CLEANING_LABEL } from '@/lib/bottomTabs';
import { termColor, Y_COLOR } from '@/lib/model';
import { formatDay } from '@/lib/time';
import { definition, displaySymbol, suggestions } from '@/lib/variables';
import { VariablePicker } from './VariablePicker';

const SUB = ['₁', '₂', '₃', '₄', '₅'];
const UNIT: Record<string, [string, string]> = { '1h': ['hour', 'hours'], '1d': ['day', 'days'], '1w': ['week', 'weeks'] };

export function ModelPanel({
  instruments,
  y,
  x,
  terms,
  ySeries,
  provenance,
  onAdd,
  onCleaningLog,
  recorded,
}: {
  instruments: readonly Instrument[];
  y: string | null;
  x: string | null;
  terms: readonly string[];
  /** The outcome's series on screen, for the sample summary. */
  ySeries: Series | null;
  /** Everything on screen, for what cleaning changed. */
  provenance: readonly Provenance[];
  onAdd: (inst: Instrument) => void;
  onCleaningLog: () => void;
  /** A workspace's fixed model (Weekend gap): its own variables, rows and provenance instead of the workspace's series. */
  recorded?: RecordedModel;
}) {
  if (recorded) return <RecordedPanel m={recorded} instruments={instruments} onAdd={onAdd} onCleaningLog={onCleaningLog} />;
  const rows = [
    ...(y ? [{ id: y, color: Y_COLOR, role: 'y' }] : []),
    ...[x, ...terms].filter((v): v is string => !!v).map((id, i) => ({ id, color: termColor(i), role: `x${SUB[i] ?? i + 1}` })),
  ];
  const inModel = rows.map((r) => r.id);
  const pts = ySeries?.points.filter((p) => p[1] != null) ?? [];
  const unit = UNIT[ySeries?.freq ?? '1d'] ?? UNIT['1d'];
  const cleaned = new Map<string, number>();
  const seen = new Set<string>();
  for (const p of provenance)
    for (const c of p.cleaning) {
      const k = [p.source, p.endpoint, c.kind, c.count, c.detail].join('|');
      if (seen.has(k)) continue;
      seen.add(k);
      cleaned.set(c.kind, (cleaned.get(c.kind) ?? 0) + c.count);
    }

  return (
    <div className="mp">
      <div className="mp-head">In the model</div>
      {rows.map((r) => {
        const inst = instruments.find((i) => i.id === r.id);
        return (
          <div key={r.id} className="mp-var">
            <span className="mp-bar" style={{ background: r.color }} aria-hidden="true" />
            <div className="mp-text">
              <span className="mp-name">{inst ? inst.name : displaySymbol(r.id)}</span>
              <span className="mp-def">{inst ? definition(inst) : 'not in the instrument list'}</span>
            </div>
            <span className="mp-role" aria-label={r.role === 'y' ? 'outcome' : 'driver'}>
              {r.role}
            </span>
          </div>
        );
      })}

      <div className="mp-head mp-sep">Add a variable</div>
      <div className="mp-pad">
        <VariablePicker instruments={instruments} exclude={inModel} onPick={onAdd} autoFocus={false} limit={6} listWhenEmpty={false} />
      </div>
      <span className="mp-sugg-head">Suggested</span>
      {suggestions(instruments, inModel).map((inst) => (
        <button key={inst.id} type="button" className="mp-sugg" aria-label={`Add ${inst.name} to the model`} onClick={() => onAdd(inst)}>
          <span>{inst.name}</span>
          <span aria-hidden="true">+</span>
        </button>
      ))}

      <div className="mp-head mp-sep">Sample</div>
      <div className="mp-pad mp-sample">
        {pts.length ? (
          <>
            <span className="mp-n">
              {pts.length} {pts.length === 1 ? unit[0] : unit[1]}
            </span>
            <span className="mp-range">
              {formatDay(pts[0][0])} – {formatDay(pts[pts.length - 1][0])}
            </span>
          </>
        ) : (
          <span className="mp-range">The outcome’s series is not on screen yet.</span>
        )}
      </div>
      <div className="mp-clean">
        {[...cleaned.entries()].map(([kind, n]) => (
          <div key={kind} className="mp-clean-row">
            <span>{CLEANING_LABEL[kind as keyof typeof CLEANING_LABEL] ?? kind}</span>
            <span>{n}</span>
          </div>
        ))}
        {cleaned.size === 0 && <div className="mp-clean-row">Nothing removed or filled</div>}
        <button type="button" className="wb-link" onClick={onCleaningLog}>
          View cleaning log →
        </button>
      </div>
    </div>
  );
}

export interface RecordedModel {
  vars: { name: string; def: string; role: 'y' | 'x'; }[];
  rows: number | null;
  unit: [string, string];
  from: string | null;
  to: string | null;
  provenance: readonly Provenance[];
}

function RecordedPanel({ m, instruments, onAdd, onCleaningLog }: { m: RecordedModel; instruments: readonly Instrument[]; onAdd: (inst: Instrument) => void; onCleaningLog: () => void }) {
  const cleaned = new Map<string, number>();
  for (const p of m.provenance) for (const c of p.cleaning) cleaned.set(c.kind, (cleaned.get(c.kind) ?? 0) + c.count);
  let x = 0;
  return (
    <div className="mp">
      <div className="mp-head">In the model</div>
      {m.vars.map((v) => {
        const i = v.role === 'x' ? x++ : -1;
        return (
          <div key={v.name} className="mp-var">
            <span className="mp-bar" style={{ background: v.role === 'y' ? Y_COLOR : termColor(i) }} aria-hidden="true" />
            <div className="mp-text">
              <span className="mp-name">{v.name}</span>
              <span className="mp-def">{v.def}</span>
            </div>
            <span className="mp-role" aria-label={v.role === 'y' ? 'outcome' : 'driver'}>
              {v.role === 'y' ? 'y' : `x${SUB[i] ?? i + 1}`}
            </span>
          </div>
        );
      })}

      <div className="mp-head mp-sep">Add a variable</div>
      <p className="mp-note">Adding a variable leaves this model and fits your own.</p>
      <div className="mp-pad">
        <VariablePicker instruments={instruments} exclude={[]} onPick={onAdd} autoFocus={false} limit={6} listWhenEmpty={false} />
      </div>

      <div className="mp-head mp-sep">Sample</div>
      <div className="mp-pad mp-sample">
        {m.rows != null && m.from && m.to ? (
          <>
            <span className="mp-n">
              {m.rows} {m.rows === 1 ? m.unit[0] : m.unit[1]}
            </span>
            <span className="mp-range">
              {formatDay(m.from)} – {formatDay(m.to)}
            </span>
          </>
        ) : (
          <span className="mp-range">Fitting…</span>
        )}
      </div>
      <div className="mp-clean">
        {[...cleaned.entries()].map(([kind, n]) => (
          <div key={kind} className="mp-clean-row">
            <span>{CLEANING_LABEL[kind as keyof typeof CLEANING_LABEL] ?? kind}</span>
            <span>{n}</span>
          </div>
        ))}
        {cleaned.size === 0 && <div className="mp-clean-row">Nothing removed or filled</div>}
        <button type="button" className="wb-link" onClick={onCleaningLog}>
          View cleaning log →
        </button>
      </div>
    </div>
  );
}
