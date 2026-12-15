'use client';

// Left sidebar (BL-09): the watchlist, and the active studies as a tree (panes with their overlays, lenses, tests).
import { freshness, observedFreq, provenanceTitle } from '@/lib/freshness';
import type { Instrument, Series } from '@contracts';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api, describeError } from '@/lib/api';
import { fmtNum } from '@/lib/format';
import { studyTree, watchField, type TreeNode } from '@/lib/sidebar';
import { formatDay, lastDays } from '@/lib/time';
import type { ItemRef } from '@/lib/workspace';
import { useReportProvenance } from './ProvenanceProvider';
import { RetryButton, State } from './State';
import { useSnapshotMode } from './SnapshotStamp';
import { useDataAsOf } from './useDataAsOf';

// ---------- watchlist ----------

type WatchLoad = { status: 'loading' } | { status: 'ok'; series: Series | null } | { status: 'error'; error: string };

function useWatchSeries(ids: readonly string[], instruments: readonly Instrument[]): Record<string, WatchLoad> {
  const asOf = useDataAsOf();
  const [loads, setLoads] = useState<Record<string, WatchLoad>>({});
  const byField = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const id of ids) {
      const inst = instruments.find((i) => i.id === id);
      if (!inst) continue;
      const f = watchField(inst);
      groups.set(f, [...(groups.get(f) ?? []), id]);
    }
    return [...groups.entries()].map(([field, list]) => ({ field, ids: list.sort() }));
  }, [ids, instruments]);
  const reqKey = JSON.stringify(byField);

  useEffect(() => {
    if (asOf == null) return;
    let alive = true;
    const range = lastDays(30, asOf);
    for (const g of byField) {
      setLoads((l) => {
        const next = { ...l };
        for (const id of g.ids) if (!next[id] || next[id].status === 'error') next[id] = { status: 'loading' };
        return next;
      });
      api
        .series({ ids: g.ids, field: g.field as Series['field'], freq: '1d', ...range })
        .then((list) => {
          if (!alive) return;
          setLoads((l) => {
            const next = { ...l };
            for (const id of g.ids) next[id] = { status: 'ok', series: list.find((s) => s.instrumentId === id) ?? null };
            return next;
          });
        })
        .catch((e) => {
          if (!alive) return;
          const error = describeError(e);
          setLoads((l) => {
            const next = { ...l };
            for (const id of g.ids) next[id] = { status: 'error', error };
            return next;
          });
        });
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reqKey is byField's identity
  }, [asOf, reqKey]);
  return loads;
}

function Sparkline({ points }: { points: Series['points'] }) {
  const vals = points.map((p) => p[1]).filter((v): v is number => v != null && Number.isFinite(v));
  if (vals.length < 2) return <svg className="spark" aria-hidden="true" />;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const w = 56;
  const h = 18;
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${((i / (vals.length - 1)) * w).toFixed(1)},${(hi === lo ? h / 2 : h - 1 - ((v - lo) / (hi - lo)) * (h - 2)).toFixed(1)}`).join('');
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}


export function Watchlist({
  ids,
  instruments,
  pair,
  onUse,
  onCompare,
  onPin,
  onWatch,
  pinned,
  instrumentsError,
  onRetryInstruments,
}: {
  ids: readonly string[];
  instruments: readonly Instrument[];
  pair: { y: string | null; x: string | null };
  onUse: (id: string) => void;
  onCompare: (id: string) => void;
  onPin: (inst: Instrument) => void;
  onWatch: (id: string, on: boolean) => void;
  pinned: (inst: Instrument) => boolean;
  /** GET /instruments failed (or was empty). */
  instrumentsError?: string | null;
  onRetryInstruments?: () => void;
}) {
  const snapshot = useSnapshotMode();
  const loads = useWatchSeries(ids, instruments);
  const groups = useMemo(
    () =>
      ids.flatMap((id) => {
        const l = loads[id];
        if (l?.status !== 'ok' || !l.series) return [];
        const inst = instruments.find((i) => i.id === id);
        return [{ usedBy: `Watchlist · ${inst?.symbol ?? id}`, provenance: [l.series.provenance], cadence: { freq: observedFreq(l.series.points) ?? l.series.freq, calendar: inst?.calendar } }];
      }),
    [ids, loads, instruments],
  );
  const provs = useMemo(() => groups.flatMap((g) => g.provenance), [groups]);
  useReportProvenance('watchlist', groups);
  const unwatched = instruments.filter((i) => !ids.includes(i.id));

  return (
    <section className="side-section" aria-label="Watchlist">
      <div className="side-head">
        Watchlist
        {provs.some((p) => p.sample) && (
          <span className="tag-sample" title="These values come from sample data, not a live fetch">
            sample
          </span>
        )}
      </div>
      {instrumentsError && instruments.length === 0 ? (
        <State
          compact
          kind="error"
          title="Could not load instruments"
          error={instrumentsError}
          action={onRetryInstruments ? { label: 'Retry', onClick: onRetryInstruments } : undefined}
        />
      ) : instruments.length === 0 ? (
        <State compact kind="loading" title="Loading instruments…" />
      ) : ids.length === 0 ? (
        <State compact kind="empty" title="Nothing watched">
          Pick an instrument below, or type “watch SOL” in the command bar.
        </State>
      ) : (
        <ul className="watch-list">
          {ids.map((id) => {
            const inst = instruments.find((i) => i.id === id);
            const load = loads[id];
            const series = load?.status === 'ok' ? load.series : null;
            const last = series ? [...series.points].reverse().find((p) => p[1] != null) : undefined;
            const cadence = series ? { freq: observedFreq(series.points) ?? series.freq, calendar: inst?.calendar } : undefined;
            const fresh = series ? freshness(series.provenance, cadence) : null;
            const role = pair.y === id ? 'Y' : pair.x === id ? 'X' : null;
            return (
              <li key={id} className={`watch-row${role ? ' in-use' : ''}`}>
                <button
                  type="button"
                  className="watch-main"
                  onClick={() => onUse(id)}
                  disabled={!inst}
                  title={inst ? `Use ${inst.symbol} as Y in every study` : 'Not in GET /instruments'}
                >
                  <span className="mono watch-sym">{inst?.symbol ?? id}</span>
                  {role && <span className="role-tag mono">{role}</span>}
                  {series && <Sparkline points={series.points} />}
                  <span className="mono watch-val" title={series ? provenanceTitle([series.provenance], cadence) : undefined}>
                    {!inst ? (
                      <span className="error small">unknown</span>
                    ) : !load || load.status === 'loading' ? (
                      <span className="muted small">…</span>
                    ) : load.status === 'error' ? (
                      <span className="error small" title={load.error}>
                        error
                      </span>
                    ) : last ? (
                      fmtNum(last[1])
                    ) : (
                      <span className="muted small">no data</span>
                    )}
                  </span>
                </button>
                <span className="watch-meta mono dim small" title={series ? provenanceTitle([series.provenance], cadence) : undefined}>
                  {series && last ? `${series.field} · ${formatDay(last[0], false)}` : load?.status === 'error' ? load.error : inst?.assetClass.replace(/_/g, ' ')}
                  {!snapshot && fresh?.status === 'stale' && (
                    <span className="stale-tag" title={fresh.reason}>
                      stale
                    </span>
                  )}
                </span>
                {inst && (
                  <span className="watch-actions">
                    <button type="button" className="btn-mini" onClick={() => onCompare(id)} title={`Use ${inst.symbol} as X (the driver)`} disabled={role === 'X'}>
                      vs
                    </button>
                    <button type="button" className="btn-mini" onClick={() => onPin(inst)} disabled={pinned(inst)} title={pinned(inst) ? 'Already a pane' : `Add ${inst.symbol} as a pane`}>
                      pane
                    </button>
                    <button type="button" className="btn-x" onClick={() => onWatch(id, false)} aria-label={`Stop watching ${inst.symbol}`}>
                      ×
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {unwatched.length > 0 && (
        <select name="watchAdd"
          className="watch-add"
          aria-label="Add to watchlist"
          value=""
          onChange={(e) => {
            if (e.target.value) onWatch(e.target.value, true);
          }}
        >
          <option value="">＋ Watch…</option>
          {unwatched.map((i) => (
            <option key={i.id} value={i.id}>
              {i.symbol} · {i.assetClass.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      )}
    </section>
  );
}

// ---------- active-studies tree ----------

export interface TreeRow {
  status: 'loading' | 'ok' | 'error';
  name: string;
  sub: string;
  badge?: React.ReactNode;
  onRetry?: () => void;
}

export function StudyTree({
  items,
  row,
  focused,
  onFocus,
  onRemove,
}: {
  items: readonly ItemRef[];
  row: (i: ItemRef) => TreeRow;
  focused: string | null;
  onFocus: (key: string) => void;
  onRemove: (key: string) => void;
}) {
  const tree = useMemo(() => studyTree(items), [items]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const ref = useRef<HTMLUListElement>(null);

  if (!items.length)
    return (
      <section className="side-section" aria-label="Active studies">
        <div className="side-head">Active studies</div>
        <State compact kind="empty" title="Nothing in this workspace yet">
          Use ＋ Analysis or the command bar, or Reset for the default studies.
        </State>
      </section>
    );

  // Roving focus: arrow keys move between visible rows, Left/Right collapse and expand.
  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const rows = [...(ref.current?.querySelectorAll<HTMLElement>('[role=treeitem]') ?? [])].filter((el) => el.offsetParent !== null);
    // The deepest row holding focus (a group row contains its children, so take the last match).
    let i = -1;
    rows.forEach((el, j) => {
      if (el.contains(document.activeElement)) i = j;
    });
    const go = (j: number) => rows[Math.max(0, Math.min(rows.length - 1, j))]?.focus();
    const id = rows[i]?.dataset.node;
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (e.key === 'ArrowLeft' && id && rows[i]?.getAttribute('aria-expanded') === 'true') setCollapsed((c) => ({ ...c, [id]: true }));
    else if (e.key === 'ArrowRight' && id && rows[i]?.getAttribute('aria-expanded') === 'false') setCollapsed((c) => ({ ...c, [id]: false }));
    else return;
    e.preventDefault();
  };

  const renderNode = (n: TreeNode, level: number): React.ReactNode => {
    if (n.kind === 'group') {
      const open = !collapsed[n.id];
      return (
        <li key={n.id} role="treeitem" aria-selected={false} aria-expanded={open} aria-level={level} data-node={n.id} tabIndex={-1} className="tree-group" title={n.hint}>
          <button type="button" className="tree-toggle side-sub" onClick={() => setCollapsed((c) => ({ ...c, [n.id]: open }))} tabIndex={-1}>
            <Chevron open={open} />
            {n.label} <span className="dim">{n.count}</span>
          </button>
          {open && (
            <ul role="group">
              {n.children.map((c) => renderNode(c, level + 1))}
            </ul>
          )}
        </li>
      );
    }
    const r = row(n.item);
    const hasKids = n.children.length > 0;
    const open = !collapsed[n.id];
    return (
      <li
        key={n.id}
        role="treeitem"
        aria-level={level}
        aria-selected={focused === n.item.key}
        aria-expanded={hasKids ? open : undefined}
        data-node={n.id}
        tabIndex={focused === n.item.key || (!focused && level === 2 && n === firstLeaf(tree)) ? 0 : -1}
        className={`study-item status-${r.status}${focused === n.item.key ? ' focused' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          onFocus(n.item.key);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onFocus(n.item.key);
          } else if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            onRemove(n.item.key);
          }
        }}
      >
        <div className="study-line">
          {hasKids ? (
            <button
              type="button"
              className="tree-caret"
              tabIndex={-1}
              aria-label={open ? 'Collapse' : 'Expand'}
              onClick={(e) => {
                e.stopPropagation();
                setCollapsed((c) => ({ ...c, [n.id]: open }));
              }}
            >
              <Chevron open={open} />
            </button>
          ) : level > 2 ? (
            <span className="tree-elbow" aria-hidden="true">
              └
            </span>
          ) : null}
          <span className="study-name">{r.name}</span>
          {r.status === 'loading' && <span className="muted small">running…</span>}
          {r.status === 'error' && <span className="tag-error">error</span>}
          {r.status === 'error' && r.onRetry && <RetryButton onRetry={r.onRetry} />}
          {r.badge}
          <button
            type="button"
            className="btn-x"
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(n.item.key);
            }}
            aria-label={`Remove ${r.name}`}
            title="Remove from workspace (Delete)"
          >
            ×
          </button>
        </div>
        <div className={`mono small ${r.status === 'error' ? 'error' : 'muted'}`}>{r.sub}</div>
        {hasKids && open && <ul role="group">{n.children.map((c) => renderNode(c, level + 1))}</ul>}
      </li>
    );
  };

  return (
    <section className="side-section" aria-label="Active studies">
      <div className="side-head">Active studies</div>
      <ul role="tree" aria-label="Active studies" className="tree" ref={ref} onKeyDown={onKey}>
        {tree.map((n) => renderNode(n, 1))}
      </ul>
    </section>
  );
}

function firstLeaf(tree: TreeNode[]): TreeNode | undefined {
  for (const g of tree) if (g.kind === 'group' && g.children.length) return g.children[0];
  return undefined;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={`chev${open ? ' open' : ''}`} viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
      <path d="M3 2 L7 5 L3 8" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}
