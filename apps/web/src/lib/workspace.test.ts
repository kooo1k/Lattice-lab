import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StudyDef } from '@contracts';
import { buildRegistry } from './registry';
import { defaultWorkspace, parseWorkspace, reconcile, refFromDef, studyKey, workspaceReducer, type WorkspaceDoc } from './workspace';

const defs = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../contracts/fixtures/studies.json', import.meta.url)), 'utf8'),
) as StudyDef[];
const reg = buildRegistry(defs);

describe('workspace document (BL-02)', () => {
  it('opens with the demo studies the catalogue has, BTC price first', () => {
    const doc = defaultWorkspace(reg);
    expect(doc.items.map((i) => (i.source === 'series' ? i.key : i.studyId))).toEqual([
      'series:btc:price:1d',
      'rolling_beta',
      'regime_shading',
      'regime_scatter',
      'corr_surface',
      'granger',
    ]);
    expect(doc.lensTab).toBe(doc.items.find((i) => i.placement === 'lens')?.key);
  });

  it('keys studies by id and sorted params', () => {
    expect(studyKey('rolling_beta', { y: 'btc', x: 'us10y_real' })).toBe('rolling_beta(x=us10y_real,y=btc)');
    expect(studyKey('granger', {})).toBe('granger');
  });

  it('round-trips through JSON', () => {
    const doc: WorkspaceDoc = { ...defaultWorkspace(reg), selection: { from: 100, to: 200 }, layout: { bottomTab: 'data', paneStretch: { a: 1.5 } } };
    expect(parseWorkspace(JSON.stringify(doc))).toEqual(doc);
  });

  it('rejects bad storage and drops bad items', () => {
    expect(parseWorkspace('not json')).toBeNull();
    expect(parseWorkspace({ version: 99, id: 'x', items: [] })).toBeNull();
    const doc = parseWorkspace({
      version: 1,
      id: 'macro',
      items: [
        { key: 'a', source: 'study', studyId: 'granger', placement: 'test', params: {} },
        { key: 'a', source: 'study', studyId: 'granger', placement: 'test', params: {} }, // duplicate key
        { key: 'b', source: 'study', studyId: 'x', placement: 'nowhere', params: {} }, // bad placement
        { key: 'c', source: 'series', instrumentId: 'btc', field: 'price', freq: '5m' }, // bad freq
        { key: 'd', source: 'study', studyId: 'x', placement: 'lens', params: { w: { nested: 1 } } }, // bad params
      ],
      selection: { from: 300, to: 100 },
      lensTab: 'zzz',
      layout: { bottomTab: 'nope', paneStretch: { p: -1, q: 2 } },
    });
    expect(doc?.items.map((i) => i.key)).toEqual(['a']);
    expect(doc?.selection).toEqual({ from: 100, to: 300 });
    expect(doc?.lensTab).toBeNull();
    expect(doc?.layout).toEqual({ bottomTab: 'tests', paneStretch: { q: 2 } });
  });

  it('reconciles with the catalogue', () => {
    const doc = defaultWorkspace(reg);
    const stale: WorkspaceDoc = {
      ...doc,
      items: [...doc.items, { key: 'gone', source: 'study', studyId: 'gone', placement: 'lens', params: {} }],
      lensTab: 'gone',
    };
    const fixed = reconcile(stale, reg);
    expect(fixed.items.some((i) => i.key === 'gone')).toBe(false);
    expect(fixed.lensTab).toBe(doc.lensTab);
  });

  it('adds, removes and moves the lens tab to a neighbour', () => {
    let doc = defaultWorkspace(reg);
    const wg = refFromDef(reg.byId.get('weekend_gap')!);
    doc = workspaceReducer(doc, { type: 'add', ref: wg });
    expect(doc.lensTab).toBe(wg.key);
    expect(workspaceReducer(doc, { type: 'add', ref: wg }).items.length).toBe(doc.items.length); // no duplicates
    doc = workspaceReducer(doc, { type: 'remove', key: wg.key });
    expect(doc.lensTab).toBe(doc.items.filter((i) => i.placement === 'lens').at(-1)?.key);
    const beta = doc.items.find((i) => i.source === 'study' && i.studyId === 'rolling_beta')!;
    doc = workspaceReducer(doc, { type: 'paneStretch', stretch: { [beta.key]: 2 } });
    doc = workspaceReducer(doc, { type: 'remove', key: beta.key });
    expect(doc.layout.paneStretch).toEqual({});
  });

  it('clears an overlay target when its pane is removed', () => {
    const base = defaultWorkspace(reg);
    const pane = base.items[0];
    const ov = { ...refFromDef(reg.byId.get('regime_shading')!), key: 'ov', target: pane.key };
    let doc = workspaceReducer(base, { type: 'add', ref: ov });
    doc = workspaceReducer(doc, { type: 'remove', key: pane.key });
    const after = doc.items.find((i) => i.key === 'ov');
    expect(after && after.source === 'study' ? after.target : 'x').toBeUndefined();
  });
});
