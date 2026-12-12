// Command bar (BL-06): parse typed commands into workspace actions. Pure; the component previews and runs them.
//
//   add rolling beta BTC ~ US10Y_real 60D     add a study (Y ~ X, window)
//   test granger · lens weekend gap NVDAx      verbs that pick a placement: test, lens, overlay, pane
//   use ETH   ·   use ETH ~ US2Y   ·   vs US2Y change the instrument (Y, or Y and X, or X)
//   remove placebo                             remove a study from the workspace
//   range 29 Oct to now   ·   clear range      select a range on the shared time axis
//   watch SOL   ·   unwatch SOL                watchlist
// Several commands can be chained with " · ", ";" or " then ".
import type { Instrument, Placement, StudyInput } from '@contracts';
import { PLACEMENT_LABEL } from './registry';
import type { Sec } from './time';
import { studyKey, type ItemRef, type StudyRef } from './workspace';

/** Something the command bar can add: a catalogue entry, or a known study the catalogue does not list. */
export interface Addable {
  studyId: string;
  name: string;
  placement: Placement;
  params: Record<string, string | number>;
  inputs: StudyInput[];
}

export type Command =
  | { kind: 'add'; ref: StudyRef; label: string }
  | { kind: 'instrument'; y?: string; x?: string; label: string }
  | { kind: 'remove'; key: string; label: string }
  | { kind: 'range'; range: { from: Sec; to: Sec } | null; label: string }
  | { kind: 'watch'; instrumentId: string; on: boolean; label: string }
  | { kind: 'error'; message: string };

export interface CommandContext {
  addable: readonly Addable[];
  instruments: readonly Instrument[];
  items: readonly ItemRef[];
  /** Display name for a workspace item. */
  nameOf: (i: ItemRef) => string;
  now: Sec;
}

const VERBS = ['add', 'test', 'lens', 'overlay', 'pane', 'use', 'vs', 'remove', 'rm', 'range', 'select', 'clear', 'watch', 'unwatch'] as const;
type Verb = (typeof VERBS)[number];
const PLACEMENT_VERB: Partial<Record<Verb, Placement>> = { test: 'test', lens: 'lens', overlay: 'overlay', pane: 'pane' };
const FILLER = new Set(['a', 'an', 'the', 'of', 'on', 'with', 'for', 'and', 'to', 'in', 'study', 'analysis']);
const WINDOW = /^\d+[dwmy](,\d+[dwmy])*$/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function splitCommands(input: string): string[] {
  return input
    .split(/\s+·\s+|;|\s+then\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function findInstrument(token: string, instruments: readonly Instrument[]): Instrument | null {
  const t = token.toLowerCase();
  return instruments.find((i) => i.id.toLowerCase() === t || i.symbol.toLowerCase() === t) ?? null;
}

interface Tokens {
  verb: Verb | null;
  words: string[];
  instruments: Instrument[];
  pair: { y: Instrument; x: Instrument } | null;
  window: string | null;
  unknown: string[];
}

function tokenize(segment: string, instruments: readonly Instrument[]): Tokens {
  // "BTC~US10Y" and "BTC ~ US10Y" both become three tokens.
  const raw = segment.replace(/~/g, ' ~ ').split(/\s+/).filter(Boolean);
  const first = raw[0]?.toLowerCase();
  const verb = (VERBS as readonly string[]).includes(first ?? '') ? (first as Verb) : null;
  const rest = verb ? raw.slice(1) : raw;
  const out: Tokens = { verb, words: [], instruments: [], pair: null, window: null, unknown: [] };
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i];
    if (tok === '~') {
      const y = findInstrument(rest[i - 1] ?? '', instruments);
      const x = findInstrument(rest[i + 1] ?? '', instruments);
      if (y && x) out.pair = { y, x };
      else out.unknown.push(`${rest[i - 1] ?? ''} ~ ${rest[i + 1] ?? ''}`.trim());
      continue;
    }
    const inst = findInstrument(tok, instruments);
    if (inst) {
      out.instruments.push(inst);
      continue;
    }
    if (WINDOW.test(tok)) {
      out.window = tok.toUpperCase();
      continue;
    }
    const w = tok.toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (w && !FILLER.has(w)) out.words.push(w);
  }
  return out;
}

function haystack(a: Addable): string[] {
  return `${a.name} ${a.studyId.replace(/_/g, ' ')}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** Addables whose name or id contains every word (as a word prefix), best match first. */
export function matchAddable(addable: readonly Addable[], words: readonly string[], placement?: Placement): Addable[] {
  const pool = placement ? addable.filter((a) => a.placement === placement) : addable;
  if (words.length === 0) return [...pool];
  const scored: { a: Addable; score: number }[] = [];
  for (const a of pool) {
    const hay = haystack(a);
    if (words.join('_') === a.studyId) {
      scored.push({ a, score: 1000 });
      continue;
    }
    if (!words.every((w) => hay.some((h) => h.startsWith(w)))) continue;
    // Prefer entries where the words cover more of the name (fewer extra words).
    scored.push({ a, score: 100 - (hay.length - words.length) });
  }
  return scored.sort((p, q) => q.score - p.score).map((s) => s.a);
}

function hasParam(a: Addable, name: string): boolean {
  return a.inputs.some((i) => i.name === name) || name in a.params;
}

/** The ref an addable becomes with the instruments and window typed. */
export function buildRef(a: Addable, t: Pick<Tokens, 'pair' | 'instruments' | 'window'>): StudyRef {
  const params = { ...a.params };
  if (t.pair) {
    if (hasParam(a, 'y')) params.y = t.pair.y.id;
    if (hasParam(a, 'x')) params.x = t.pair.x.id;
  } else if (t.instruments.length) {
    const [first, second] = t.instruments;
    if (hasParam(a, 'y')) params.y = first.id;
    else if (hasParam(a, 'asset')) params.asset = first.id;
    if (second && hasParam(a, 'x')) params.x = second.id;
  }
  if (t.window && hasParam(a, 'window')) params.window = t.window;
  return { key: studyKey(a.studyId, params), source: 'study', studyId: a.studyId, placement: a.placement, params };
}

function describeRef(a: Addable, ref: StudyRef, instruments: readonly Instrument[]): string {
  const sym = (id: unknown) => instruments.find((i) => i.id === id)?.symbol ?? String(id);
  const p = ref.params;
  const bits: string[] = [];
  if (p.y != null && p.x != null) bits.push(`${sym(p.y)} ~ ${sym(p.x)}`);
  else if (p.y != null) bits.push(sym(p.y));
  if (p.asset != null) bits.push(sym(p.asset));
  if (p.window != null) bits.push(String(p.window));
  return `Add ${a.name} (${PLACEMENT_LABEL[a.placement].toLowerCase()})${bits.length ? ` · ${bits.join(' · ')}` : ''}`;
}

/** "29 Oct", "29 Oct 2026", "2026-10-29", "now", "today". A date with no year is the most recent one not after now. */
export function parseDay(text: string, now: Sec): Sec | null {
  const t = text.trim().toLowerCase();
  if (t === 'now' || t === 'today') return now;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (iso) {
    const [y, mo, d] = [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])];
    const ms = Date.UTC(y, mo, d);
    return new Date(ms).getUTCDate() === d && new Date(ms).getUTCMonth() === mo ? Math.floor(ms / 1000) : null;
  }
  const m = /^(\d{1,2})\s+([a-z]{3})[a-z]*\.?(?:\s+(\d{4}))?$/.exec(t);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2]);
  if (month < 0) return null;
  const day = Number(m[1]);
  const nowYear = new Date(now * 1000).getUTCFullYear();
  let year = m[3] ? Number(m[3]) : nowYear;
  let ms = Date.UTC(year, month, day);
  if (!m[3] && ms / 1000 > now) ms = Date.UTC(--year, month, day);
  const d = new Date(ms);
  if (d.getUTCDate() !== day) return null; // 31 Feb
  return Math.floor(ms / 1000);
}

function parseSegment(segment: string, ctx: CommandContext): Command {
  const t = tokenize(segment, ctx.instruments);
  const verb = t.verb ?? 'add';
  const sym = (i: Instrument) => i.symbol;

  if (verb === 'range' || verb === 'select' || (verb === 'clear' && /range|selection/.test(segment))) {
    const body = segment.replace(/^\s*(range|select)\s*/i, '').trim();
    if (verb === 'clear' || /^(clear|none|all)$/i.test(body)) return { kind: 'range', range: null, label: 'Clear the selected range' };
    const parts = body.split(/\s+(?:to|until|-|→)\s+|\s*→\s*/i);
    if (parts.length !== 2) return { kind: 'error', message: 'Range needs two dates, e.g. "range 29 Oct to now".' };
    const a = parseDay(parts[0], ctx.now);
    const b = parseDay(parts[1], ctx.now);
    if (a == null || b == null) return { kind: 'error', message: `Could not read the date "${a == null ? parts[0] : parts[1]}".` };
    if (a === b) return { kind: 'error', message: 'The range is empty.' };
    const range = { from: Math.min(a, b), to: Math.max(a, b) };
    return { kind: 'range', range, label: `Select ${parts[0]} → ${parts[1]}` };
  }

  if (verb === 'use' || verb === 'vs') {
    if (t.pair) return { kind: 'instrument', y: t.pair.y.id, x: t.pair.x.id, label: `Use ${sym(t.pair.y)} ~ ${sym(t.pair.x)}` };
    const inst = t.instruments[0];
    if (!inst) return { kind: 'error', message: `Unknown instrument${t.words.length ? ` "${t.words.join(' ')}"` : ''}.` };
    return verb === 'vs'
      ? { kind: 'instrument', x: inst.id, label: `Compare against ${sym(inst)}` }
      : { kind: 'instrument', y: inst.id, label: `Use ${sym(inst)}` };
  }

  if (verb === 'watch' || verb === 'unwatch') {
    const inst = t.instruments[0];
    if (!inst) return { kind: 'error', message: `Unknown instrument${t.words.length ? ` "${t.words.join(' ')}"` : ''}.` };
    return { kind: 'watch', instrumentId: inst.id, on: verb === 'watch', label: `${verb === 'watch' ? 'Watch' : 'Stop watching'} ${sym(inst)}` };
  }

  if (verb === 'remove' || verb === 'rm') {
    if (!t.words.length && !t.instruments.length) return { kind: 'error', message: 'Remove what? e.g. "remove placebo".' };
    const words = [...t.words, ...t.instruments.map((i) => i.symbol.toLowerCase())];
    const hit = ctx.items.find((i) => {
      const hay = `${ctx.nameOf(i)} ${i.source === 'study' ? i.studyId.replace(/_/g, ' ') : i.instrumentId}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    if (!hit) return { kind: 'error', message: `Nothing in this workspace matches "${words.join(' ')}".` };
    return { kind: 'remove', key: hit.key, label: `Remove ${ctx.nameOf(hit)}` };
  }

  if (verb === 'clear') return { kind: 'error', message: 'Did you mean "clear range"?' };

  const placement = PLACEMENT_VERB[verb];
  if (!t.words.length) return { kind: 'error', message: `Which ${placement ?? 'analysis'}? e.g. "${verb} ${placement === 'test' ? 'granger' : 'rolling beta'}".` };
  const hits = matchAddable(ctx.addable, t.words, placement);
  if (!hits.length)
    return { kind: 'error', message: `No ${placement ? `${placement} ` : ''}analysis matches "${t.words.join(' ')}".${t.unknown.length ? ` Unknown: ${t.unknown.join(', ')}.` : ''}` };
  const ref = buildRef(hits[0], t);
  return { kind: 'add', ref, label: describeRef(hits[0], ref, ctx.instruments) };
}

export function parseCommands(input: string, ctx: CommandContext): Command[] {
  return splitCommands(input).map((s) => parseSegment(s, ctx));
}

/** Options to show under the bar for the segment being typed (the last one). */
export function suggestions(input: string, ctx: CommandContext, limit = 6): { addable: Addable; ref: StudyRef; label: string }[] {
  const segs = splitCommands(input);
  const last = segs[segs.length - 1] ?? '';
  const t = tokenize(last, ctx.instruments);
  const verb = t.verb ?? 'add';
  if (!['add', 'test', 'lens', 'overlay', 'pane'].includes(verb)) return [];
  return matchAddable(ctx.addable, t.words, PLACEMENT_VERB[verb])
    .slice(0, limit)
    .map((a) => {
      const ref = buildRef(a, t);
      return { addable: a, ref, label: describeRef(a, ref, ctx.instruments) };
    });
}
