import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StudyDef } from '@contracts';
import { buildRegistry } from './registry';
import { cleanName, initialWorkspace, newWorkspaceId, parseIndex, serializeIndex, workspaceHref } from './workspaces';

const defs = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contracts/fixtures/studies.json', import.meta.url)), 'utf8')) as StudyDef[];
const reg = buildRegistry(defs);

describe('workspace switcher (BL-10)', () => {
  it('always lists the built-ins first, then your own; junk entries are skipped', () => {
    expect(parseIndex(null).map((e) => e.id)).toEqual(['weekend', 'macro', 'onchain']);
    expect(parseIndex('not json').map((e) => e.id)).toEqual(['weekend', 'macro', 'onchain']);
    const raw = JSON.stringify([{ id: 'eth-desk', name: ' ETH desk ' }, { id: 'macro', name: 'Rates' }, { id: 'BAD ID' }, { id: 'eth-desk', name: 'dup' }, 7]);
    const list = parseIndex(raw);
    expect(list.map((e) => [e.id, e.name, e.builtin])).toEqual([
      ['weekend', 'Weekend gap', true],
      ['macro', 'Rates', true],
      ['onchain', 'On-chain Solana', true],
      ['eth-desk', 'ETH desk', false],
    ]);
    expect(parseIndex(serializeIndex(list))).toEqual(list);
  });

  it('makes unique, URL-safe ids and clean names', () => {
    const list = parseIndex(JSON.stringify([{ id: 'eth-desk', name: 'ETH desk' }]));
    expect(newWorkspaceId('ETH desk', list)).toBe('eth-desk-2');
    expect(newWorkspaceId('Café & Rates!', list)).toBe('cafe-rates');
    expect(newWorkspaceId('!!!', list)).toBe('workspace');
    expect(newWorkspaceId('On-chain', list)).toBe('on-chain');
    expect(cleanName('  a   b ')).toBe('a b');
    expect(cleanName('   ')).toBeNull();
    expect(workspaceHref('macro')).toBe('/app/macro');
    expect(workspaceHref('eth-desk')).toBe('/app/eth-desk');
  });

  it('seeds each workspace: the macro demo, the weekend-gap model, the SOL starter, one price pane for a new one', () => {
    // Macro liquidity: BTC against the US 10Y real yield (the studies' X) plus bank reserves, opening on its panes.
    const macro = initialWorkspace(reg, { id: 'macro', name: 'Macro liquidity' });
    expect(macro.items[0].key).toBe('series:btc:price:1d');
    expect(macro.items.some((i) => i.key === 'series:reserves:level:1w')).toBe(true);
    expect(macro.terms).toEqual(['reserves', 'usd_broad']);
    expect(macro.layout.centerView).toBe('series');
    expect(macro.model).toBeUndefined();
    expect(macro.items.some((i) => i.source === 'study' && i.studyId === 'weekend_gap')).toBe(false);
    // Weekend gap: the recorded NVDA model in the workbench, with the weekend-gap lens.
    const weekend = initialWorkspace(reg, { id: 'weekend', name: 'Weekend gap' });
    expect(weekend.model).toBe('weekend_gap');
    expect(weekend.layout.centerView).toBe('series');
    expect(weekend.items[0].key).toBe('series:nvdax:price:1d');
    expect(weekend.lensTab).toBe(weekend.items.find((i) => i.source === 'study' && i.studyId === 'weekend_gap')?.key);
    expect(weekend.watchlist[0]).toBe('nvdax');
    const onchain = initialWorkspace(reg, { id: 'onchain', name: 'On-chain Solana' });
    expect(onchain.items[0].key).toBe('series:sol:price:1d');
    expect(onchain.watchlist[0]).toBe('sol');
    // A catalogue study takes the params given for this workspace over the catalogue defaults.
    const breaks = onchain.items.find((i) => i.source === 'study' && i.studyId === 'structural_breaks');
    const corr = initialWorkspace(buildRegistry([...defs, { ...defs[0], id: 'rolling_corr_multi' }]), { id: 'onchain', name: 'x' }).items[1];
    expect(corr.source === 'study' && corr.params).toMatchObject({ x: 'btc', y: 'sol' });
    expect(corr.placement).toBe('pane');
    expect(breaks?.source === 'study' && breaks.params).toMatchObject({ x: 'btc', y: 'sol' });
    const mine = initialWorkspace(reg, { id: 'eth-desk', name: 'ETH desk' });
    expect(mine.items.map((i) => i.key)).toEqual(['series:btc:price:1d']);
    expect([mine.id, mine.name]).toEqual(['eth-desk', 'ETH desk']);
  });
});
