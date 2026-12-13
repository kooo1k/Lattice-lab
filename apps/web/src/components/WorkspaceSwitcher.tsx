'use client';

// Workspace switcher (BL-10): tabs for every workspace; + creates one, double-click renames, × deletes your own.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { storageKey } from '@/lib/workspace';
import { BUILTIN, cleanName, INDEX_KEY, MAX_NAME, newWorkspaceId, parseIndex, serializeIndex, workspaceHref, type WorkspaceEntry } from '@/lib/workspaces';

// ---------- the index, shared by every component and kept in step across tabs ----------

const listeners = new Set<() => void>();
let cache: { raw: string | null; list: WorkspaceEntry[] } | null = null;

function read(): WorkspaceEntry[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(INDEX_KEY);
  } catch {
    raw = null;
  }
  if (!cache || cache.raw !== raw) cache = { raw, list: parseIndex(raw) };
  return cache.list;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === INDEX_KEY) fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

/** Throws when the browser refuses storage, so the caller can say so. */
function write(list: readonly WorkspaceEntry[]) {
  window.localStorage.setItem(INDEX_KEY, serializeIndex(list));
  listeners.forEach((fn) => fn());
}

const SERVER_LIST = [...BUILTIN];

export function useWorkspaceList(): WorkspaceEntry[] {
  return useSyncExternalStore(subscribe, read, () => SERVER_LIST);
}

// ---------- the tabs ----------

type Editing = { kind: 'new' } | { kind: 'rename'; id: string } | null;

export function WorkspaceSwitcher({ active }: { active?: string }) {
  const list = useWorkspaceList();
  const router = useRouter();
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 5000);
    return () => clearTimeout(t);
  }, [error]);

  const save = useCallback(
    (next: WorkspaceEntry[]) => {
      try {
        write(next);
        return true;
      } catch (e) {
        setError(`Could not save: ${(e as Error).message}`);
        return false;
      }
    },
    [],
  );

  const create = (name: string) => {
    const n = cleanName(name);
    setEditing(null);
    if (!n) return;
    const id = newWorkspaceId(n, list);
    if (save([...list, { id, name: n, builtin: false }])) router.push(workspaceHref(id));
  };
  const rename = (id: string, name: string) => {
    const n = cleanName(name);
    setEditing(null);
    if (!n) return;
    save(list.map((e) => (e.id === id ? { ...e, name: n } : e)));
  };
  const remove = (entry: WorkspaceEntry) => {
    if (!window.confirm(`Delete the workspace “${entry.name}”? Its studies and layout are removed from this browser.`)) return;
    if (!save(list.filter((e) => e.id !== entry.id))) return;
    try {
      window.localStorage.removeItem(storageKey(entry.id));
    } catch {
      /* the index no longer lists it; a stale document is harmless */
    }
    if (active === entry.id) router.push(workspaceHref('macro'));
  };

  return (
    <nav aria-label="Workspaces" className="ws-tabs">
      {list.map((w) =>
        editing?.kind === 'rename' && editing.id === w.id ? (
          <NameInput key={w.id} initial={w.name} label={`Rename ${w.name}`} onDone={(v) => (v == null ? setEditing(null) : rename(w.id, v))} />
        ) : (
          <span key={w.id} className={`ws-tab-wrap${active === w.id ? ' active' : ''}`}>
            <Link
              href={workspaceHref(w.id)}
              className="ws-tab"
              aria-current={active === w.id ? 'page' : undefined}
              title="Double-click to rename"
              onDoubleClick={(e) => {
                e.preventDefault();
                setEditing({ kind: 'rename', id: w.id });
              }}
              onKeyDown={(e) => {
                if (e.key === 'F2') {
                  e.preventDefault();
                  setEditing({ kind: 'rename', id: w.id });
                }
              }}
            >
              {w.name}
            </Link>
            {!w.builtin && (
              <button type="button" className="ws-del" aria-label={`Delete workspace ${w.name}`} title="Delete workspace" onClick={() => remove(w)}>
                ×
              </button>
            )}
          </span>
        ),
      )}
      {editing?.kind === 'new' ? (
        <NameInput initial="" label="New workspace name" onDone={(v) => (v == null ? setEditing(null) : create(v))} />
      ) : (
        <button type="button" className="ws-tab ws-add" aria-label="New workspace" title="New workspace" onClick={() => setEditing({ kind: 'new' })}>
          +
        </button>
      )}
      {error && (
        <span className="ws-error small" role="alert">
          {error}
        </span>
      )}
    </nav>
  );
}

/** Inline name field: Enter saves, Escape cancels, leaving it saves a non-empty name. */
function NameInput({ initial, label, onDone }: { initial: string; label: string; onDone: (v: string | null) => void }) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <input name="workspaceName"
      ref={ref}
      className="ws-name-input"
      aria-label={label}
      placeholder="Workspace name"
      maxLength={MAX_NAME}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(v);
        else if (e.key === 'Escape') finish(null);
      }}
      onBlur={() => finish(v.trim() ? v : null)}
    />
  );
}
