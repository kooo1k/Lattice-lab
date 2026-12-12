// Sidebar model (BL-09): the active-studies tree and the watchlist's series field. Pure, for tests.
import type { Field, Instrument, Placement } from '@contracts';
import { PLACEMENT_HINT, PLACEMENT_LABEL, PLACEMENTS } from './registry';
import type { ItemRef } from './workspace';

export type TreeNode =
  | { kind: 'group'; id: string; placement: Placement; label: string; hint: string; count: number; children: TreeNode[] }
  | { kind: 'item'; id: string; item: ItemRef; children: TreeNode[] };

/**
 * Groups by placement. An overlay with a target pane is nested under that pane; an overlay without a target
 * draws on every pane, so it stays in the Overlays group.
 */
export function studyTree(items: readonly ItemRef[]): TreeNode[] {
  const paneKeys = new Set(items.filter((i) => i.placement === 'pane').map((i) => i.key));
  const nested = (i: ItemRef) => i.source === 'study' && i.placement === 'overlay' && i.target != null && paneKeys.has(i.target);
  const out: TreeNode[] = [];
  for (const pl of PLACEMENTS) {
    const group = items.filter((i) => i.placement === pl && !nested(i));
    const count = items.filter((i) => i.placement === pl).length;
    if (!group.length) continue;
    out.push({
      kind: 'group',
      id: `group:${pl}`,
      placement: pl,
      label: PLACEMENT_LABEL[pl],
      hint: PLACEMENT_HINT[pl],
      count,
      children: group.map((i) => ({
        kind: 'item',
        id: i.key,
        item: i,
        children:
          pl === 'pane'
            ? items.filter((o) => nested(o) && o.source === 'study' && o.target === i.key).map((o) => ({ kind: 'item', id: o.key, item: o, children: [] }))
            : [],
      })),
    });
  }
  return out;
}

/** 24/7 markets are watched by price; macro releases (rates, liquidity) by level. */
export function watchField(inst: Pick<Instrument, 'calendar'>): Field {
  return inst.calendar === 'release' ? 'level' : 'price';
}
