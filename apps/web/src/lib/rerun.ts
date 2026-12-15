import type { StudyResult } from '@contracts';

export interface RerunComparison {
  dataHashMatches: boolean;
  codeVersionMatches: boolean;
  outputs: readonly { output: string; matches: boolean }[];
}

export type StudyRerunResult = StudyResult & { rerunComparison?: RerunComparison };
export type RerunOutcome = { status: 'match'; compared: number } | { status: 'differ'; diffs: string[] };

export function parseRerunKey(value: string | string[] | undefined): string | null {
  return typeof value === 'string' && value.length === 64 && /^[0-9a-f]+$/.test(value) ? value : null;
}

export function savedStudyPath(id: string): string | null {
  return id.length === 38 && /^study_[0-9a-f]+$/.test(id) ? `/study-results/${id}` : null;
}

const outputLabel = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());

function outputName(path: string) {
  if (path.startsWith('stats.')) return path.slice('stats.'.length);
  if (path.startsWith('payload.data.')) return `Result data · ${outputLabel(path.slice('payload.data.'.length))}`;
  if (path.startsWith('payload.')) return `Result · ${outputLabel(path.slice('payload.'.length))}`;
  return outputLabel(path);
}

/** Only the engine's comparison can establish exact reproduction. */
export function summarizeRerun(comparison: RerunComparison | null | undefined): RerunOutcome {
  if (!comparison) return { status: 'differ', diffs: ['The API returned no re-run comparison.'] };
  const diffs: string[] = [];
  if (comparison.dataHashMatches !== true) {
    diffs.push(comparison.dataHashMatches === false ? 'Data hash changed.' : 'Data hash was not compared.');
  }
  if (comparison.codeVersionMatches !== true) {
    diffs.push(comparison.codeVersionMatches === false ? 'Code version changed.' : 'Code version was not compared.');
  }
  const outputs = Array.isArray(comparison.outputs) ? comparison.outputs : [];
  if (!outputs.length) diffs.push('The API returned no output comparisons.');
  for (const output of outputs) {
    if (!output || typeof output.output !== 'string' || !output.output.trim() || typeof output.matches !== 'boolean') {
      diffs.push('The API returned an incomplete output comparison.');
    } else if (!output.matches) diffs.push(outputName(output.output));
  }
  return diffs.length ? { status: 'differ', diffs: [...new Set(diffs)] } : { status: 'match', compared: outputs.length };
}
