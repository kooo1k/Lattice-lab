import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Instrument, StudyDef } from '@contracts';
import { matchAddable, parseCommands, parseDay, splitCommands, suggestions, type Addable, type CommandContext } from './command';
import { buildRegistry, defaultParams } from './registry';
import { currentPair, defaultWorkspace, workspaceReducer } from './workspace';

const fixture = (f: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../contracts/fixtures/${f}`, import.meta.url)), 'utf8'));
const defs = fixture('studies.json') as StudyDef[];
const instruments = fixture('instruments.json') as Instrument[];
const reg = buildRegistry(defs);
const addable: Addable[] = [
  ...defs.map((d) => ({ studyId: d.id, name: d.name, placement: d.placement, params: defaultParams(d), inputs: d.inputs })),
  { studyId: 'placebo', name: 'Placebo', placement: 'test', params: {}, inputs: [] },
];
const doc = defaultWorkspace(reg);
const NOW = Date.UTC(2026, 11, 12) / 1000;
const ctx: CommandContext = {
  addable,
  instruments,
  items: doc.items,
  nameOf: (i) => (i.source === 'study' ? (reg.byId.get(i.studyId)?.name ?? i.studyId) : i.instrumentId),
  now: NOW,
};

describe('command bar (BL-06)', () => {
  it('adds a study with the pair and window typed', () => {
    const [c] = parseCommands('add rolling beta ETH ~ Reserves 30D', ctx);
    expect(c.kind).toBe('add');
    if (c.kind !== 'add') return;
    expect(c.ref.studyId).toBe('rolling_beta');
    expect(c.ref.params).toMatchObject({ y: 'eth', x: 'reserves', window: '30D' });
    expect(c.label).toContain('ETH ~ Reserves');
  });

  it('reads "BTC~US10Y_real" without spaces and a bare study name as add', () => {
    const [c] = parseCommands('rolling beta BTC~US10Y_real', ctx);
    expect(c.kind === 'add' && c.ref.params).toMatchObject({ y: 'btc', x: 'us10y_real' });
  });

  it('limits test/lens verbs to that placement', () => {
    const [t] = parseCommands('test granger', ctx);
    expect(t.kind === 'add' && t.ref.studyId).toBe('granger');
    const [bad] = parseCommands('test rolling beta', ctx);
    expect(bad.kind).toBe('error');
    expect(matchAddable(addable, ['gr'], 'test').map((a) => a.studyId)).toEqual(['granger']);
  });

  it('changes the instrument', () => {
    expect(parseCommands('use ETH', ctx)[0]).toMatchObject({ kind: 'instrument', y: 'eth' });
    expect(parseCommands('vs Reserves', ctx)[0]).toMatchObject({ kind: 'instrument', x: 'reserves' });
    expect(parseCommands('use SOL ~ reserves', ctx)[0]).toMatchObject({ kind: 'instrument', y: 'sol', x: 'reserves' });
    expect(parseCommands('use NOPE', ctx)[0].kind).toBe('error');
  });

  it('removes a study in the workspace by name', () => {
    const [c] = parseCommands('remove granger', ctx);
    expect(c.kind).toBe('remove');
    expect(parseCommands('remove nothing-like-this', ctx)[0].kind).toBe('error');
  });

  it('selects and clears a range; dates without a year are the most recent past one', () => {
    const [c] = parseCommands('range 29 Oct to now', ctx);
    expect(c).toMatchObject({ kind: 'range', range: { from: Date.UTC(2026, 9, 29) / 1000, to: NOW } });
    expect(parseDay('20 Dec', NOW)).toBe(Date.UTC(2025, 11, 20) / 1000);
    expect(parseDay('2026-02-31', NOW)).toBeNull();
    expect(parseDay('31 Feb', NOW)).toBeNull();
    expect(parseCommands('clear range', ctx)[0]).toMatchObject({ kind: 'range', range: null });
    expect(parseCommands('range yesterday to now', ctx)[0].kind).toBe('error');
  });

  it('chains commands', () => {
    expect(splitCommands('use ETH · test granger; range 1 Nov to now then remove placebo')).toHaveLength(4);
    expect(parseCommands('use ETH · test granger', ctx).map((c) => c.kind)).toEqual(['instrument', 'add']);
  });

  it('suggests analyses for the segment being typed', () => {
    expect(suggestions('use ETH · test ', ctx).map((s) => s.addable.placement)).toEqual(['test', 'test']);
    expect(suggestions('add reg', ctx).map((s) => s.addable.studyId)).toEqual(['regime_shading', 'regime_scatter']);
    expect(suggestions('use ETH', ctx)).toEqual([]);
  });
});

describe('changing the instrument', () => {
  it('rewrites Y in every study and the Y price pane, keeping lens tab, targets and pane heights', () => {
    const cur = currentPair(doc);
    expect(cur).toEqual({ y: 'btc', x: 'us10y_real' });
    const withLayout = workspaceReducer(doc, { type: 'paneStretch', stretch: { 'series:btc:price:1d': 2 } });
    const next = workspaceReducer(withLayout, { type: 'instrument', y: 'eth' });
    expect(currentPair(next)).toEqual({ y: 'eth', x: 'us10y_real' });
    expect(next.items.some((i) => i.key === 'series:eth:price:1d')).toBe(true);
    expect(next.items.some((i) => i.key === 'series:btc:price:1d')).toBe(false);
    expect(next.items.some((i) => i.key === 'series:reserves:level:1w')).toBe(true); // not Y: unchanged
    expect(next.layout.paneStretch).toEqual({ 'series:eth:price:1d': 2 });
    expect(next.items.map((i) => i.key)).toContain(next.lensTab);
    expect(next.items).toHaveLength(doc.items.length);
  });
});
