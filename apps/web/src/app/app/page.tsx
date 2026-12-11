import { AppShell } from '@/components/AppShell';

export const metadata = { title: 'Workstation · Lattice' };

export default function WorkstationPage() {
  return (
    <AppShell workspace="macro">
      <div className="state muted">The workstation is not built yet.</div>
    </AppShell>
  );
}
