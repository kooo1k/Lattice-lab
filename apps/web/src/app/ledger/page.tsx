import { AppShell } from '@/components/AppShell';
import { LedgerPage } from '@/components/LedgerPage';

export const metadata = { title: 'Research ledger · Lattice' };

export default function Ledger() {
  return (
    <AppShell>
      <LedgerPage />
    </AppShell>
  );
}
