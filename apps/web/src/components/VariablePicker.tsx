'use client';

// Variable search (v2): instruments by symbol or name, keyboard friendly. Used by the model field and the left panel.
import type { Instrument } from '@contracts';
import { useId, useMemo, useState } from 'react';
import { ASSET_CLASS_WORDS, searchInstruments } from '@/lib/variables';

export function VariablePicker({
  instruments,
  exclude = [],
  onPick,
  onClose,
  placeholder,
  autoFocus = true,
  limit = 8,
  listWhenEmpty = true,
}: {
  instruments: readonly Instrument[];
  exclude?: readonly string[];
  onPick: (inst: Instrument) => void;
  onClose?: () => void;
  placeholder?: string;
  autoFocus?: boolean;
  limit?: number;
  /** List matches before anything is typed (popovers); off for the inline search. */
  listWhenEmpty?: boolean;
}) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const hits = useMemo(() => (!q.trim() && !listWhenEmpty ? [] : searchInstruments(instruments, q, exclude).slice(0, limit)), [instruments, q, exclude, limit, listWhenEmpty]);
  const pick = (i: number) => {
    const inst = hits[i];
    if (inst) onPick(inst);
  };
  return (
    <div className="vpick">
      <label className="vsearch">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input name="variable"
          autoFocus={autoFocus}
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls={listId}
          aria-activedescendant={hits[active] ? `${listId}-${active}` : undefined}
          aria-label="Search variables"
          placeholder={placeholder ?? `Search ${instruments.length} series`}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, hits.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              pick(active);
            } else if (e.key === 'Escape') onClose?.();
          }}
        />
      </label>
      <ul id={listId} role="listbox" aria-label="Matching series" className="vpick-list">
        {hits.map((inst, i) => (
          <li
            key={inst.id}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setActive(i)}
            onClick={() => pick(i)}
          >
            <span className="vpick-name">{inst.name}</span>
            <span className="vpick-meta">
              {inst.symbol} · {ASSET_CLASS_WORDS[inst.assetClass] ?? inst.assetClass}
            </span>
          </li>
        ))}
        {hits.length === 0 && q.trim() !== '' && <li className="vpick-empty">No series matches “{q}”.</li>}
      </ul>
    </div>
  );
}
