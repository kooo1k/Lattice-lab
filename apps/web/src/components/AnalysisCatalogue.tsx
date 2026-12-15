'use client';

import { labelWords } from '@/lib/format';
import { studyDisplayName } from '@/lib/studyNames';

// "+ Analysis" catalogue (BL-05): search, categories; each entry shows its question, method and where it lands.
import type { StudyDef } from '@contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CATEGORIES, CATEGORY_LABEL, countByCategory, filterCatalogue, type CategoryFilter } from '@/lib/catalogue';
import { PLACEMENT_HINT, PLACEMENT_LABEL } from '@/lib/registry';
import { refFromDef, type StudyRef } from '@/lib/workspace';

export interface PaneOption {
  key: string;
  name: string;
}

export function AnalysisCatalogue({
  open,
  defs,
  activeKeys,
  panes,
  initialCategory = 'all',
  onAdd,
  onClose,
}: {
  open: boolean;
  defs: StudyDef[];
  /** Keys of items already in the workspace. */
  activeKeys: ReadonlySet<string>;
  /** Panes an overlay can be drawn on, top to bottom. */
  panes: PaneOption[];
  initialCategory?: CategoryFilter;
  onAdd: (ref: StudyRef) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>(initialCategory);
  const [targets, setTargets] = useState<Record<string, string>>({});

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) {
      setCategory(initialCategory);
      d.showModal();
      searchRef.current?.focus();
    } else if (!open && d.open) d.close();
  }, [open, initialCategory]);

  const counts = useMemo(() => countByCategory(defs), [defs]);
  const shown = useMemo(() => filterCatalogue(defs, query, category), [defs, query, category]);

  return (
    <dialog
      ref={dialogRef}
      className="catalogue"
      aria-labelledby="catalogue-title"
      onClose={onClose}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose(); // click on the backdrop
      }}
    >
      <div className="cat-head">
        <h2 id="catalogue-title">Add analysis</h2>
        <input name="analysisSearch"
          ref={searchRef}
          type="search"
          className="mono"
          aria-label="Search analyses"
          placeholder="Search by question, method or name: correlation, granger, regime…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" className="btn-icon" aria-label="Close" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="cat-body">
        <nav className="cat-cats" aria-label="Categories">
          {(['all', ...CATEGORIES] as CategoryFilter[]).map((c) => (
            <button
              key={c}
              type="button"
              className="cat-cat"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
              disabled={c !== 'all' && counts[c] === 0}
            >
              <span>{c === 'all' ? 'All' : CATEGORY_LABEL[c]}</span>
              <span className="mono muted">{counts[c] ?? 0}</span>
            </button>
          ))}
          <p className="cat-legend">
            Where it lands: <b>Pane</b> stacks on the shared time axis, <b>Overlay</b> draws on an existing pane, <b>Lens</b> opens on
            the right, <b>Test</b> lands in the Tests table.
          </p>
        </nav>
        <ul className="cat-list" aria-label="Analyses">
          {shown.map((d) => {
            const ref = refFromDef(d);
            const added = activeKeys.has(ref.key);
            const needsTarget = d.placement === 'overlay' && panes.length > 1;
            const target = targets[d.id] ?? panes[0]?.key;
            return (
              <li key={d.id} className="cat-item">
                <div className="cat-text">
                  <div className="cat-name">{studyDisplayName(d.id, labelWords(d.name))}</div>
                  <div className="muted">{d.question}</div>
                  <div className="mono dim small">{d.method}</div>
                </div>
                <div className="cat-where">
                  <span className="kind-tag" data-kind={d.placement} title={PLACEMENT_HINT[d.placement]}>
                    {PLACEMENT_LABEL[d.placement]}
                  </span>
                  <span className="small dim">{PLACEMENT_HINT[d.placement]}</span>
                  {needsTarget && (
                    <label className="small dim cat-target">
                      on{' '}
                      <select name="analysisTarget" value={target} onChange={(e) => setTargets((t) => ({ ...t, [d.id]: e.target.value }))}>
                        {panes.map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                <button
                  type="button"
                  className="btn-add"
                  disabled={added || (d.placement === 'overlay' && panes.length === 0)}
                  title={d.placement === 'overlay' && panes.length === 0 ? 'Add a pane first: an overlay draws on a pane' : undefined}
                  onClick={() => onAdd(d.placement === 'overlay' && target ? { ...ref, target } : ref)}
                >
                  {added ? 'Added' : 'Add'}
                </button>
              </li>
            );
          })}
          {shown.length === 0 && (
            <li className="cat-empty muted">
              No analysis matches “{query}”{category !== 'all' ? ` in ${CATEGORY_LABEL[category]}` : ''}.
            </li>
          )}
        </ul>
      </div>
    </dialog>
  );
}
