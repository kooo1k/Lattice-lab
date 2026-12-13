// Workspace switcher (BL-10): the list of workspaces, kept in localStorage next to each workspace document.
import type { Registry } from './registry';
import { defaultWorkspace, DEFAULT_ITEMS, type CenterView, type DefaultItem, type ModelPreset, type WorkspaceDoc } from './workspace';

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
  { source: 'study', studyId: 'rolling_corr_multi', placement: 'pane', params: { x: 'btc', y: 'sol', window: '30D,90D' } },
  { source: 'series', placement: 'pane', instrumentId: 'btc', field: 'price', freq: '1d' },
  { source: 'study', studyId: 'structural_breaks', placement: 'overlay', params: { x: 'btc', y: 'sol' } },
];
/** The asset the Weekend gap starter opens on; other pages default to it too. */
export const DEFAULT_WEEKEND_ASSET = 'nvdax';
/**
 * Weekend gap (BL-11): the workbench on the recorded NVDA model (Monday gap ~ weekend move + stress × weekend),
 * with tokenized NVIDIA and BTC (whose volatility states define stress) and the weekend-gap lens.
 */
export const WEEKEND_ITEMS: readonly DefaultItem[] = [
  { source: 'series', placement: 'pane', instrumentId: 'nvdax', field: 'price', freq: '1d' },
  { source: 'series', placement: 'pane', instrumentId: 'btc', field: 'price', freq: '1d' },
  { source: 'study', studyId: 'regime_shading', placement: 'overlay', params: { y: 'btc' } },
  { source: 'study', studyId: 'weekend_gap', placement: 'lens', params: { asset: DEFAULT_WEEKEND_ASSET } },
];
export const BLANK_ITEMS: readonly DefaultItem[] = [{ source: 'series', placement: 'pane', instrumentId: 'btc', field: 'price', freq: '1d' }];

export const BUILTIN: readonly WorkspaceEntry[] = [
  { id: 'weekend', name: 'Weekend gap', builtin: true },
  { id: 'macro', name: 'Macro liquidity', builtin: true },
  { id: 'onchain', name: 'On-chain Solana', builtin: true },
];
interface StarterSpec {
  items: readonly DefaultItem[];
  watchlist?: string[];
  terms?: string[];
  model?: ModelPreset;
  centerView?: CenterView;
}
const BUILTIN_SPEC: Record<string, StarterSpec> = {
  // BTC against the US 10Y real yield (the studies' X), bank reserves and the dollar; opens on the model page.
  macro: { items: DEFAULT_ITEMS, terms: ['reserves', 'usd_broad'], centerView: 'series' },
  weekend: { items: WEEKEND_ITEMS, watchlist: ['nvdax', 'tslax', 'aaplx', 'spyx', 'btc'], model: 'weekend_gap', centerView: 'series' },
  // On-chain Solana opens on its pools view: the screen, pool depth and exit liquidity (BL-16).
  onchain: { items: ONCHAIN_ITEMS, watchlist: ['sol', 'btc', 'eth', 'nvdax', 'tslax'], centerView: 'pools' },
};

/** The document a workspace starts with: the demo for the built-ins, one price pane for a new one. */
export function initialWorkspace(reg: Registry, entry: Pick<WorkspaceEntry, 'id' | 'name'>): WorkspaceDoc {
  const spec = BUILTIN_SPEC[entry.id];
  const doc = defaultWorkspace(reg, entry.id, entry.name, spec?.items ?? BLANK_ITEMS);
  const withList: WorkspaceDoc = {
    ...doc,
    ...(spec?.watchlist ? { watchlist: [...spec.watchlist] } : {}),
    ...(spec?.terms ? { terms: [...spec.terms] } : {}),
    ...(spec?.model ? { model: spec.model } : {}),
    layout: { ...doc.layout, ...(spec?.centerView ? { centerView: spec.centerView } : {}) },
  };
  return withList;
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
