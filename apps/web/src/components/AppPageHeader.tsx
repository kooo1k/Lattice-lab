import type { ReactNode } from 'react';

export function AppPageHeader({
  title,
  metadata,
  metadataDetail = metadata,
  actions,
}: {
  title: string;
  metadata?: string;
  metadataDetail?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="app-page-header">
      <div className="app-page-heading">
        <h1 title={title}>{title}</h1>
        {metadata && <p title={metadataDetail}>{metadata}</p>}
      </div>
      {actions && <div className="app-page-actions">{actions}</div>}
    </header>
  );
}
