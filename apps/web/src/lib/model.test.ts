import { describe, expect, it } from 'vitest';
import type { Instrument } from '@contracts';
import { applyParams, estimationLabel, estimationOf, regimeLabel, regimesOf } from './model';
import { definition, displaySymbol, searchInstruments, suggestions } from './variables';
import { studyKey, workspaceReducer, type ItemRef, type WorkspaceDoc } from './workspace';

const study = (studyId: string, params: Record<string, string | number>, placement: ItemRef['placement'] = 'pane'): ItemRef => ({
  key: studyKey(studyId, params),
  source: 'study',
  studyId,
  placement,
  params,
});
const items: ItemRef[] = [
  { key: 'series:btc:price:1d', source: 'series', placement: 'pane', instrumentId: 'btc', field: 'price', freq: '1d' },
  study('rolling_beta', { x: 'us10y_real', y: 'btc', window: '60D' }),
  study('rolling_corr_multi', { x: 'us10y_real', y: 'btc', window: '7D,30D,60D' }),
  study('granger', { x: 'us10y_real', y: 'btc', maxlags: 5 }, 'test'),
  study('regime_scatter', { x: 'us10y_real', y: 'btc', state: 'estimated' }, 'lens'),
];

describe('workbench model settings', () => {
  it('reads the window, lags and regime settings from the items', () => {
    expect(estimationOf(items)).toEqual({ window: '60D', lags: 5 });
    expect(estimationLabel(estimationOf(items))).toBe('60-day window · 5 lags');
    expect(estimationLabel({ window: null, lags: 1 })).toBe('1 lag');
    expect(estimationLabel({ window: null, lags: null })).toBe('Estimation');
    expect(regimesOf(items)).toEqual({ source: 'estimated', shaded: false });
    expect(regimeLabel({ source: 'estimated', shaded: true })).toBe('Regimes estimated');
    expect(regimeLabel({ source: 'provided', shaded: false })).toBe('Regimes as provided · hidden');
    expect(regimeLabel({ source: null, shaded: true })).toBe('All regimes');
    expect(regimeLabel({ source: null, shaded: false })).toBe('No regimes');
  });

  it('changes only the items that take a setting, and keeps a multi-window list as it is', () => {
    const { items: out, renamed } = applyParams(items, { window: '90D', maxlags: 3 }, studyKey);
    expect(out.map((i) => i.key)).toEqual([
      'series:btc:price:1d',
      'rolling_beta(window=90D,x=us10y_real,y=btc)',
      'rolling_corr_multi(window=7D,30D,60D,x=us10y_real,y=btc)',
      'granger(maxlags=3,x=us10y_real,y=btc)',
      'regime_scatter(state=estimated,x=us10y_real,y=btc)',
    ]);
    expect(renamed.get(items[1].key)).toBe('rolling_beta(window=90D,x=us10y_real,y=btc)');
  });

  it('adds a term with its pane and removes both; saves settings through the reducer', () => {
    const doc: WorkspaceDoc = { version: 1, id: 'w', name: 'w', items, lensTab: null, selection: null, watchlist: [], layout: { bottomTab: 'tests', paneStretch: {} } } as WorkspaceDoc;
    const pane: ItemRef = { key: 'series:eth:price:1d', source: 'series', placement: 'pane', instrumentId: 'eth', field: 'price', freq: '1d' };
    const added = workspaceReducer(doc, { type: 'term', add: { instrumentId: 'eth', pane } });
    expect(added.terms).toEqual(['eth']);
    expect(added.items.at(-1)?.key).toBe('series:eth:price:1d');
    expect(workspaceReducer(added, { type: 'term', add: { instrumentId: 'eth', pane } })).toBe(added);
    const removed = workspaceReducer(added, { type: 'term', remove: 'eth' });
    expect(removed.terms).toEqual([]);
    expect(removed.items.some((i) => i.key === pane.key)).toBe(false);
    const set = workspaceReducer(doc, { type: 'params', set: { state: 'provided' } });
    expect(regimesOf(set.items).source).toBe('provided');
  });
});

describe('variables', () => {
  const list: Instrument[] = [
    { id: 'btc', symbol: 'BTC', name: 'Bitcoin', assetClass: 'crypto', calendar: '24x7', ids: {} },
    { id: 'sol', symbol: 'SOL', name: 'Solana', assetClass: 'crypto', calendar: '24x7', ids: {} },
    { id: 'us10y_real', symbol: 'US10Y_real', name: 'US 10Y real yield', assetClass: 'rate', calendar: 'release', ids: {} },
    { id: 'nvdax', symbol: 'NVDAx', name: 'NVIDIA tokenized', assetClass: 'tokenized_stock', calendar: '24x7', ids: {} },
  ];
  it('describes, names and searches', () => {
    expect(definition(list[0])).toBe('Bitcoin price, USD · trades 24/7');
    expect(definition(list[2])).toBe('US 10Y real yield, % · official release');
    expect(displaySymbol('US10Y_real')).toBe('US10Y real');
    expect(searchInstruments(list, 'so').map((i) => i.id)).toEqual(['sol']);
    expect(searchInstruments(list, 'yield').map((i) => i.id)).toEqual(['us10y_real']);
    expect(searchInstruments(list, '', ['btc']).map((i) => i.id)).toEqual(['sol', 'us10y_real', 'nvdax']);
  });
  it('suggests what the model lacks, other asset classes first', () => {
    expect(suggestions(list, ['btc', 'sol'], 2).map((i) => i.id)).toEqual(['us10y_real', 'nvdax']);
  });
});
