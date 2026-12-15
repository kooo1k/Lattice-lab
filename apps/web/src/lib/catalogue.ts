// "+ Analysis" catalogue (BL-05): categories and search over the StudyDef list from GET /studies.
import type { Category, StudyDef } from '@contracts';
import { PLACEMENT_LABEL } from './registry';
import { studyDisplayName } from './studyNames';

export const CATEGORIES: readonly Category[] = ['time_series', 'overlay', 'lens', 'test', 'risk', 'onchain'];

export const CATEGORY_LABEL: Record<Category, string> = {
  time_series: 'Time-series panes',
  overlay: 'Overlays',
  lens: 'Lenses',
  test: 'Statistical tests',
  risk: 'Risk and simulation',
  onchain: 'On-chain liquidity',
};

export type CategoryFilter = Category | 'all';

function haystack(d: StudyDef): string {
  return [studyDisplayName(d.id, d.name), d.name, d.question, d.method, d.id.replace(/_/g, ' '), PLACEMENT_LABEL[d.placement], CATEGORY_LABEL[d.category] ?? d.category]
    .join(' ')
    .toLowerCase();
}

/** Entries in the category whose text contains every word of the query (any order, case ignored). */
export function filterCatalogue(defs: readonly StudyDef[], query: string, category: CategoryFilter = 'all'): StudyDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return defs.filter((d) => (category === 'all' || d.category === category) && words.every((w) => haystack(d).includes(w)));
}

export function countByCategory(defs: readonly StudyDef[]): Record<CategoryFilter, number> {
  const out = { all: defs.length } as Record<CategoryFilter, number>;
  for (const c of CATEGORIES) out[c] = 0;
  for (const d of defs) out[d.category] = (out[d.category] ?? 0) + 1;
  return out;
}

/** The category to open on for a placement (the lens tab's "+" opens on Lenses). */
export function categoryForPlacement(p: StudyDef['placement']): CategoryFilter {
  return p === 'pane' ? 'time_series' : p;
}
