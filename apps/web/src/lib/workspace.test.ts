import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StudyDef } from '@contracts';
import { buildRegistry } from './registry';
import { DEFAULT_ITEMS, defaultWorkspace, parseWorkspace, reconcile, refFromDef, studyKey, studyName, workspaceReducer, type WorkspaceDoc } from './workspace';

const defs = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../contracts/fixtures/studies.json', import.meta.url)), 'utf8'),
) as StudyDef[];
const reg = buildRegistry(defs);

describe('workspace document (BL-02)', () => {
  it('opens with the demo workspace, BTC price first, using the catalogue where it has the study', () => {
    const doc = defaultWorkspace(reg);
    expect(doc.items.map((i) => (i.source === 'series' ? i.key : i.studyId))).toEqual([
      'series:btc:price:1d',
      'rolling_beta',
      'rolling_corr_multi',
      'series:reserves:level:1w',
      'regime_shading',
      'structural_breaks',
      'regime_scatter',
      'corr_surface',
      'granger',
      'structural_break_test',
      'placebo',
    ]);
    const beta = doc.items.find((i) => i.source === 'study' && i.studyId === 'rolling_beta');
    expect(beta && beta.source === 'study' ? beta.params : null).toEqual({ x: 'us10y_real', y: 'btc', window: '60D' }); // from the catalogue
    const breaks = doc.items.find((i) => i.source === 'study' && i.studyId === 'structural_breaks');
    expect(breaks?.placement).toBe('overlay'); // not in this catalogue: placement from the default list
    expect(doc.lensTab).toBe(doc.items.find((i) => i.placement === 'lens')?.key);
    expect(doc.lensTab).toBe(doc.items.find((i) => i.source === 'study' && i.studyId === 'regime_scatter')?.key); // the weekend gap has its own workspace
  });

  it('names studies the catalogue does not list from their id', () => {
    expect(studyName(reg, 'rolling_beta')).toBe('Rolling beta with HAC errors');
    expect(studyName(reg, 'structural_break_test')).toBe('Structural break test');
    expect(studyName(null, 'x')).toBe('X');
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

  it('keeps studies the catalogue does not list, and fixes a dangling lens tab and overlay target', () => {
    const doc = defaultWorkspace(reg);
    const stale: WorkspaceDoc = {
      ...doc,
      items: [
        ...doc.items,
        { key: 'gone', source: 'study', studyId: 'gone', placement: 'lens', params: {} },
        { key: 'ov', source: 'study', studyId: 'regime_shading', placement: 'overlay', params: {}, target: 'no-such-pane' },
      ],
      lensTab: 'missing',
    };
    const fixed = reconcile(stale);
    expect(fixed.items.some((i) => i.key === 'gone')).toBe(true);
    const ov = fixed.items.find((i) => i.key === 'ov');
    expect(ov && ov.source === 'study' ? ov.target : 'x').toBeUndefined();
    expect(fixed.lensTab).toBe(doc.lensTab);
  });

  it('adds, removes and moves the lens tab to a neighbour', () => {
    let doc = defaultWorkspace(reg);
    const wg = { ...refFromDef(reg.byId.get('weekend_gap')!), key: 'extra-lens' }; // a second copy, so it is a new item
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

  it('keeps the recorded model and the centre view, and lets you leave the model', () => {
    const doc = { ...defaultWorkspace(reg), model: 'weekend_gap' as const, layout: { bottomTab: 'tests' as const, paneStretch: {}, centerView: 'table' as const } };
    expect(parseWorkspace(JSON.stringify(doc))).toEqual(doc);
    const junk = parseWorkspace(JSON.stringify({ ...doc, model: 'other', layout: { ...doc.layout, centerView: 'x' } }))!;
    expect(junk.model).toBeUndefined();
    expect(junk.layout.centerView).toBeUndefined();
    expect(workspaceReducer(doc, { type: 'centerView', view: 'charts' }).layout.centerView).toBe('charts');
    expect('model' in workspaceReducer(doc, { type: 'clearModel' })).toBe(false);
  });

  it('reads the old Macro regime shading (BTC, US10Y real and weekly reserves) as shading on BTC daily volatility', () => {
    const doc = defaultWorkspace(buildRegistry([]));
    const old = { ...doc, items: [{ key: 'regime_shading(series=btc,us10y_real,reserves)', source: 'study', studyId: 'regime_shading', placement: 'overlay', params: { series: 'btc,us10y_real,reserves' } }] };
    const back = parseWorkspace(JSON.stringify(old));
    expect(back?.items).toEqual([{ key: 'regime_shading(y=btc)', source: 'study', studyId: 'regime_shading', placement: 'overlay', params: { y: 'btc' } }]);
    expect(DEFAULT_ITEMS.find((i) => i.source === 'study' && i.studyId === 'regime_shading')).toMatchObject({ params: { y: 'btc' } });
  });
});

describe('custom formula terms', () => {
  const base = defaultWorkspace(buildRegistry([]));
  it('adds a named formula with its own id, ignores repeats, removes by id', () => {
    let d = workspaceReducer(base, { type: 'formulaTerm', add: { label: 'BTC less lagged SOL', formula: 'btc_ret - 0.5 * lag(sol_ret, 1)' } });
    d = workspaceReducer(d, { type: 'formulaTerm', add: { label: 'BTC less lagged SOL', formula: 'btc_ret - 0.5 * lag(sol_ret, 1)' } });
    d = workspaceReducer(d, { type: 'formulaTerm', add: { label: 'ETH 5-day mean', formula: 'rolling_mean(eth_ret, 5)' } });
    expect(d.formulaTerms).toEqual([
      { id: 'custom1', label: 'BTC less lagged SOL', formula: 'btc_ret - 0.5 * lag(sol_ret, 1)' },
      { id: 'custom2', label: 'ETH 5-day mean', formula: 'rolling_mean(eth_ret, 5)' },
    ]);
    d = workspaceReducer(d, { type: 'formulaTerm', remove: 'custom1' });
    expect(d.formulaTerms?.map((t) => t.id)).toEqual(['custom2']);
    d = workspaceReducer(d, { type: 'formulaTerm', remove: 'custom2' });
    expect(d.formulaTerms).toBeUndefined();
  });
  it('keeps valid saved terms and drops malformed ones', () => {
    const saved = JSON.parse(JSON.stringify({ ...base, formulaTerms: [{ id: 'custom1', label: 'S', formula: 'btc_ret' }, { id: 'btc', label: 'x', formula: 'y' }, { id: 'custom2' }] }));
    expect(parseWorkspace(saved)?.formulaTerms).toEqual([{ id: 'custom1', label: 'S', formula: 'btc_ret' }]);
  });
});
