import { AppShell } from '@/components/AppShell';
import { Workstation } from '@/components/Workstation';

export const metadata = { title: 'Workstation · Lattice' };

export default function WorkstationPage() {
  return (
    <AppShell workspace="macro">
      <Workstation />
    </AppShell>
  );
}
