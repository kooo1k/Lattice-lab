'use client';

// Empty, loading and error states (UI-05): one look everywhere. Loading is a polite status, an error is an alert,
// and each says what happened and what to do next.
import { plainError } from '@/lib/provenance';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { stateHint } from '@/lib/states';
import { useQueuedRequests } from './useQueuedRequests';

export type StateKind = 'loading' | 'empty' | 'error';
export type StateAction = { label: string; onClick: () => void } | { label: string; href: string };

export function State({
  kind,
  title,
  children,
  action,
  error,
  compact = false,
}: {
  kind: StateKind;
  title: string;
  children?: ReactNode;
  action?: StateAction | StateAction[];
  /** For an error: the raw message, shown small, with a hint drawn from it. */
  error?: string;
  compact?: boolean;
}) {
  const queued = useQueuedRequests();
  const actions = action ? (Array.isArray(action) ? action : [action]) : [];
  const hint = kind === 'error' && error ? stateHint(error) : null;
  const detail = error ? plainError(error) : null;
  // The hint often restates the plain reason; show the reason only when it adds something.
  const showDetail = detail != null && !(hint && hint.startsWith(detail));
  return (
    <div
      className={`st st-${kind}${compact ? ' st-compact' : ''}`}
      role={kind === 'error' ? 'alert' : kind === 'loading' ? 'status' : undefined}
      aria-busy={kind === 'loading' || undefined}
    >
      <div className="st-title">
        {kind === 'loading' && <span className="spinner" aria-hidden="true" />}
        {kind === 'error' && (
          <span className="st-icon" aria-hidden="true">
            !
          </span>
        )}
        {kind === 'loading' && queued ? 'Queued…' : title}
      </div>
      {children && <div className="st-body">{children}</div>}
      {hint && <div className="st-body">{hint}</div>}
      {showDetail && (
        <div className="st-detail" title={error}>
          {detail}
        </div>
      )}
      {actions.length > 0 && (
        <div className="st-actions">
          {actions.map((a) =>
            'href' in a ? (
              <Link key={a.label} href={a.href} className="btn-ghost">
                {a.label}
              </Link>
            ) : (
              <button key={a.label} type="button" className="btn-ghost" onClick={a.onClick}>
                {a.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** Small inline retry for rows (tree, tests). */
export function RetryButton({ onRetry, label = 'Retry' }: { onRetry: () => void; label?: string }) {
  return (
    <button
      type="button"
      className="btn-mini"
      onClick={(e) => {
        e.stopPropagation();
        onRetry();
      }}
    >
      {label}
    </button>
  );
}
