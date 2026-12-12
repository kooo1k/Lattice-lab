// Variables (v2): instruments described in words, searched by symbol or name.
import type { AssetClass, Instrument } from '@contracts';

export const ASSET_CLASS_WORDS: Record<AssetClass, string> = {
  crypto: 'crypto',
  solana_token: 'Solana token',
  tokenized_stock: 'tokenized stock',
  tokenized_commodity: 'tokenized commodity',
  rate: 'interest rate',
  liquidity: 'liquidity',
  fx: 'currency',
};

const CALENDAR_WORDS: Record<Instrument['calendar'], string> = {
  '24x7': 'trades 24/7',
  nyse: 'US trading hours',
  release: 'official release',
};

/** A one-line definition: "Bitcoin price, USD · trades 24/7". */
export function definition(inst: Pick<Instrument, 'name' | 'assetClass' | 'calendar'>): string {
  const what =
    inst.assetClass === 'rate' ? `${inst.name}, %` : inst.assetClass === 'liquidity' ? `${inst.name}, level` : `${inst.name} price, USD`;
  return `${what} · ${CALENDAR_WORDS[inst.calendar]}`;
}

/** Plain display name: the symbol with underscores as words, e.g. "US10Y real". */
export function displaySymbol(symbol: string): string {
  return symbol.replace(/_/g, ' ');
}

/** Symbol prefix first, then symbol or name containing the query; excluded ids dropped. */
export function searchInstruments(list: readonly Instrument[], query: string, exclude: readonly string[] = []): Instrument[] {
  const q = query.trim().toLowerCase();
  const pool = list.filter((i) => !exclude.includes(i.id));
  if (!q) return [...pool];
  const score = (i: Instrument) => {
    const s = i.symbol.toLowerCase();
    const n = i.name.toLowerCase();
    if (s === q) return 0;
    if (s.startsWith(q)) return 1;
    if (n.startsWith(q)) return 2;
    if (s.includes(q) || n.includes(q)) return 3;
    return 9;
  };
  return pool
    .map((i) => ({ i, s: score(i) }))
    .filter((x) => x.s < 9)
    .sort((a, b) => a.s - b.s || a.i.symbol.localeCompare(b.i.symbol))
    .map((x) => x.i);
}

/** A short suggested list: instruments not in the model, from classes the model lacks first. */
export function suggestions(list: readonly Instrument[], inModel: readonly string[], n = 5): Instrument[] {
  const used = new Set(inModel);
  const usedClasses = new Set(list.filter((i) => used.has(i.id)).map((i) => i.assetClass));
  return list
    .filter((i) => !used.has(i.id))
    .sort((a, b) => Number(usedClasses.has(a.assetClass)) - Number(usedClasses.has(b.assetClass)))
    .slice(0, n);
}
