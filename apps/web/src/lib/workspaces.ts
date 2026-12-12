// Workspace switcher (BL-10): the list of workspaces, kept in localStorage next to each workspace document.
import type { Registry } from './registry';
import { defaultWorkspace, DEFAULT_ITEMS, type DefaultItem, type WorkspaceDoc } from './workspace';

export interface WorkspaceEntry {
  id: string;
  name: string;
  builtin: boolean;
}

export const INDEX_KEY = 'lattice.workspaces.v1';
export const MAX_NAME = 40;

/** On-chain Solana opens with what the API serves for SOL today; its screen, pool depth and exit-liquidity views are BL-16. */
export const ONCHAIN_ITEMS: readonly DefaultItem[] = [
  { source: 'series', placement: 'pane', instrumentId: 'sol', field: 'price', freq: '1d' },
  { source: 'study', studyId: 'rolling_corr_multi', placement: 'pane', params: { x: 'btc', y: 'sol', window: '7D,30D,60D' } },
  { source: 'series', placement: 'pane', instrumentId: 'btc', field: 'price', freq: '1d' },
  { source: 'study', studyId: 'structural_breaks', placement: 'overlay', params: { x: 'btc', y: 'sol' } },
];
export const BLANK_ITEMS: readonly DefaultItem[] = [{ source: 'series', placement: 'pane', instrumentId: 'btc', field: 'price', freq: '1d' }];

export const BUILTIN: readonly WorkspaceEntry[] = [
  { id: 'macro', name: 'Macro liquidity', builtin: true },
  { id: 'onchain', name: 'On-chain Solana', builtin: true },
];
const BUILTIN_SPEC: Record<string, { items: readonly DefaultItem[]; watchlist?: string[] }> = {
  macro: { items: DEFAULT_ITEMS },
  onchain: { items: ONCHAIN_ITEMS, watchlist: ['sol', 'btc', 'eth', 'nvdax', 'tslax'] },
};

/** The document a workspace starts with: the demo for the built-ins, one price pane for a new one. */
export function initialWorkspace(reg: Registry, entry: Pick<WorkspaceEntry, 'id' | 'name'>): WorkspaceDoc {
  const spec = BUILTIN_SPEC[entry.id];
  const doc = defaultWorkspace(reg, entry.id, entry.name, spec?.items ?? BLANK_ITEMS);
  const withList = spec?.watchlist ? { ...doc, watchlist: [...spec.watchlist] } : doc;
  // The on-chain workspace opens on its pool screen (BL-16).
  return entry.id === 'onchain' ? { ...withList, layout: { ...withList.layout, bottomTab: 'screen' } } : withList;
}

/** Built-ins first (renamable), then the user's own, from untrusted storage. */
export function parseIndex(raw: string | null): WorkspaceEntry[] {
  let saved: unknown = null;
  try {
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  const list = Array.isArray(saved) ? saved : [];
  const names = new Map<string, string>();
  const order: string[] = [];
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const { id, name } = e as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,48}$/.test(id) || names.has(id)) continue;
    names.set(id, typeof name === 'string' && name.trim() ? name.trim().slice(0, MAX_NAME) : id);
    order.push(id);
  }
  const builtins = BUILTIN.map((b) => ({ ...b, name: names.get(b.id) ?? b.name }));
  const own = order.filter((id) => !BUILTIN.some((b) => b.id === id)).map((id) => ({ id, name: names.get(id)!, builtin: false }));
  return [...builtins, ...own];
}

export function serializeIndex(list: readonly WorkspaceEntry[]): string {
  return JSON.stringify(list.map(({ id, name }) => ({ id, name })));
}

/** A URL-safe id from the name, unique in the list. */
export function newWorkspaceId(name: string, list: readonly WorkspaceEntry[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'workspace';
  const taken = new Set(list.map((e) => e.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export function cleanName(name: string): string | null {
  const n = name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  return n || null;
}

export function workspaceHref(id: string): string {
  return id === 'macro' ? '/app' : `/app/${id}`;
}
