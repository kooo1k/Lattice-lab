'use client';

import { useQueuedRequests } from './useQueuedRequests';

// A quiet placeholder in the shape of a result page (a verdict card, then two cards with chart areas), shown while the
// API works so the page keeps its layout and nothing looks frozen. The status line names what is being waited for.
export function ResultPlaceholder({ status, charts = 2 }: { status: string; charts?: 0 | 1 | 2 }) {
  const queued = useQueuedRequests();
  return (
    <div className="ph-result" aria-busy="true">
      <p className="ph-status" role="status">
        <span className="spinner" aria-hidden="true" />
        {queued ? 'Queued…' : status}
      </p>
      <div className="ph-card" aria-hidden="true">
        <div className="ph-lines">
          <span className="ph" />
          <span className="ph" />
          <span className="ph" />
        </div>
      </div>
      {charts > 0 && (
        <div className={`ph-grid ph-grid-${charts}`} aria-hidden="true">
          {Array.from({ length: charts }, (_, k) => (
            <div key={k} className="ph-card">
              <span className="ph ph-title" />
              <div className="ph-block ph-chart" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
