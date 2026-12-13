import { AppShell } from '@/components/AppShell';
import { SourcesPage } from '@/components/SourcesPage';

export const metadata = { title: 'Sources · Lattice' };

export default function Sources() {
  return (
    <AppShell>
      <SourcesPage />
    </AppShell>
  );
}
