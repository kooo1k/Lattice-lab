'use client';

import type { StudyResult } from '@contracts';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { api, ApiError, describeError, type LedgerRun } from '@/lib/api';
import { keyOf } from '@/lib/ledger';
import { summarizeRerun, type RerunOutcome } from '@/lib/rerun';
import { plainError } from '@/lib/provenance';
import { NEEDS_ENGINE } from '@/lib/engineMode';
import { useEngineOffline } from './EngineBoundary';

import { Term } from './Term';
type RerunCheck = { status: 'idle' } | { status: 'running' } | { status: 'error'; error: string } | RerunOutcome;

function CheckLine({ check }: { check: RerunCheck }) {
  if (check.status === 'idle') return null;
  if (check.status === 'running')
    return (
      <span className="repro-status" role="status">
        Fetching the recorded run…
      </span>
    );
  if (check.status === 'match')
    return (
      <span className="repro-status repro-ok" role="status">
        Reproduced exactly
      </span>
    );
  if (check.status === 'differ')
    return (
      <span className="repro-status repro-bad" role="status" title={check.diffs.join('\n')}>
        Re-run differs · {check.diffs.join(' · ')}
      </span>
    );
  return (
    <span className="repro-status repro-bad" role="status">
      {check.error}
    </span>
  );
}

function errorWords(e: unknown): string {
  if (e instanceof ApiError && e.status === 404) return 'No recorded run matches this key on this API.';
  return `The re-run did not complete: ${plainError(describeError(e))}`;
}

function KeyBox({ k, onRun, check }: { k: string; onRun: () => void; check: RerunCheck }) {
  const offline = useEngineOffline();
  const [copied, setCopied] = useState(false);
  return (
    <div className="repro" aria-label="Reproducibility key">
      <span className="eyebrow">
        <Term k="reproKey">Reproducibility key</Term>
      </span>
      <button
        type="button"
        className="repro-key mono"
        title={`${k}\nCopy the full key`}
        onClick={() =>
          void navigator.clipboard?.writeText(k).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        {copied ? 'Copied' : `${k.slice(0, 10)}…${k.slice(-6)}`}
      </button>
      <button type="button" className="action-button repro-run" onClick={onRun} disabled={offline || check.status === 'running'} title={offline ? NEEDS_ENGINE : undefined}>
        Re-run exactly
      </button>
      <CheckLine check={check} />
    </div>
  );
}

/** The key of the displayed result and its recomputation status. */
export function ReproKey({ result }: { result: StudyResult | null }) {
  const k = keyOf(result);
  const path = usePathname();
  const workspaceId = path.startsWith('/app/') ? path.split('/')[2] : 'weekend';
  const [check, setCheck] = useState<RerunCheck>({ status: 'idle' });
  if (!k || !result) return null;
  return (
    <KeyBox
      k={k}
      check={check}
      onRun={() => {
        setCheck({ status: 'running' });
        api
          .rerun(k, workspaceId)
          .then((rerun) => setCheck(summarizeRerun(rerun.rerunComparison)))
          .catch((e) => setCheck({ status: 'error', error: errorWords(e) }));
      }}
    />
  );
}

/** The key of a ledger run and its recomputation status. */
export function ReproKeyRun({ run, workspaceId }: { run: LedgerRun; workspaceId: string }) {
  const [check, setCheck] = useState<RerunCheck>({ status: 'idle' });
  if (!run.reproducibilityKey) return <p className="dim small">No reproducibility key was recorded for this run.</p>;
  const k = run.reproducibilityKey;
  return (
    <KeyBox
      k={k}
      check={check}
      onRun={() => {
        setCheck({ status: 'running' });
        api
          .rerun(k, workspaceId)
          .then((rerun) => setCheck(summarizeRerun(rerun.rerunComparison)))
          .catch((e) => setCheck({ status: 'error', error: errorWords(e) }));
      }}
    />
  );
}
