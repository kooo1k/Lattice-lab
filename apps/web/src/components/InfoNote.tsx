import type { ReactNode } from 'react';

export function InfoNote({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="app-info">
      <summary aria-label={label}>ⓘ</summary>
      <div role="note">{children}</div>
    </details>
  );
}
