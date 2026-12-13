// The user's own hypothesis for a run, in their words. The API has no field for it yet, so it is kept in this browser
// under the run's reproducibility key (which the research ledger also returns) and shown wherever that run is listed.
const KEY = 'lattice.hypotheses';

type Notes = Record<string, string>;

function read(): Notes {
  if (typeof window === 'undefined') return {};
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Notes) : {};
  } catch {
    return {};
  }
}

/** The hypothesis saved with a run, if any. */
export function hypothesisFor(reproducibilityKey: string | null | undefined): string | null {
  if (!reproducibilityKey) return null;
  return read()[reproducibilityKey] ?? null;
}

/** Saves the text with every run key given; empty text removes it. */
export function saveHypothesis(keys: (string | null | undefined)[], text: string): void {
  if (typeof window === 'undefined') return;
  const notes = read();
  const t = text.trim();
  for (const k of keys) {
    if (!k) continue;
    if (t) notes[k] = t;
    else delete notes[k];
  }
  try {
    window.localStorage.setItem(KEY, JSON.stringify(notes));
  } catch {
    // Storage full or blocked: the hypothesis stays on screen but is not kept.
  }
}
