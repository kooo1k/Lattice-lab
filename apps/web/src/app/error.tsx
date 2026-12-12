'use client';

// UI-05: a crash in any screen shows this instead of a blank page. Saved workspaces are untouched.
import Link from 'next/link';
import { useEffect } from 'react';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main className="page-state">
      <div className="st st-error" role="alert">
        <div className="st-title">
          <span className="st-icon" aria-hidden="true">
            !
          </span>
          Something broke on this screen
        </div>
        <div className="st-body">Your workspaces are saved in this browser and are not affected. Try again, or go back to the workstation.</div>
        <div className="st-detail mono">
          {error.message}
          {error.digest ? ` · ${error.digest}` : ''}
        </div>
        <div className="st-actions">
          <button type="button" className="btn-ghost" onClick={reset}>
            Try again
          </button>
          <Link href="/app" className="btn-ghost">
            Open the workstation
          </Link>
        </div>
      </div>
    </main>
  );
}
