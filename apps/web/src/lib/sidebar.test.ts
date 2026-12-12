import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StudyDef } from '@contracts';
import { buildRegistry } from './registry';
import { studyTree, watchField } from './sidebar';
import { DEFAULT_WATCHLIST, defaultWorkspace, parseWorkspace, workspaceReducer, type ItemRef } from './workspace';

const defs = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contracts/fixtures/studies.json', import.meta.url)), 'utf8')) as StudyDef[];
const doc = defaultWorkspace(buildRegistry(defs));

describe('active-studies tree (BL-09)', () => {
  it('groups by placement and nests a targeted overlay under its pane', () => {
    const pane = doc.items.find((i) => i.source === 'series')!;
    const targeted: ItemRef = { key: 'ov-t', source: 'study', studyId: 'structural_breaks', placement: 'overlay', params: {}, target: pane.key };
    const tree = studyTree([...doc.items, targeted]);
    expect(tree.map((g) => g.id)).toEqual(['group:pane', 'group:overlay', 'group:lens', 'group:test']);
    const panes = tree[0];
    const btc = panes.children.find((c) => c.id === pane.key)!;
    expect(btc.children.map((c) => c.id)).toEqual(['ov-t']);
    const overlays = tree[1];
    expect(overlays.kind === 'group' && overlays.count).toBe(3); // counts the nested one too
    expect(overlays.children.some((c) => c.id === 'ov-t')).toBe(false);
  });

  it('keeps an overlay whose target pane is gone in the Overlays group', () => {
    const lost: ItemRef = { key: 'ov-x', source: 'study', studyId: 'structural_breaks', placement: 'overlay', params: {}, target: 'nope' };
    const tree = studyTree([lost]);
    expect(tree).toHaveLength(1);
    expect(tree[0].children.map((c) => c.id)).toEqual(['ov-x']);
  });

  it('watches price for 24/7 markets and level for releases', () => {
    expect(watchField({ calendar: '24x7' })).toBe('price');
    expect(watchField({ calendar: 'release' })).toBe('level');
  });
});

describe('watchlist in the workspace document', () => {
  it('starts with the default watchlist, adds and removes without duplicates', () => {
    expect(doc.watchlist).toEqual(DEFAULT_WATCHLIST);
    const added = workspaceReducer(doc, { type: 'watch', instrumentId: 'tslax', on: true });
    expect(added.watchlist.at(-1)).toBe('tslax');
    expect(workspaceReducer(added, { type: 'watch', instrumentId: 'tslax', on: true })).toBe(added);
    expect(workspaceReducer(added, { type: 'watch', instrumentId: 'btc', on: false }).watchlist).not.toContain('btc');
  });

  it('parses an older saved document without a watchlist, and drops junk entries', () => {
    const { watchlist: _omit, ...old } = doc;
    void _omit;
    expect(parseWorkspace(JSON.stringify(old))?.watchlist).toEqual(DEFAULT_WATCHLIST);
    expect(parseWorkspace(JSON.stringify({ ...doc, watchlist: ['eth', 3, '', 'eth', null] }))?.watchlist).toEqual(['eth']);
  });
});
