import { Suspense } from 'react';
import { AppShell } from '@/components/AppShell';
import { HypothesisLab } from '@/components/HypothesisLab';
import { State } from '@/components/State';

export const metadata = { title: 'Hypothesis lab · Lattice' };

export default function LabPage() {
  return (
    <AppShell>
      <Suspense fallback={<State kind="loading" title="Opening the Hypothesis lab…" />}>
        <HypothesisLab />
      </Suspense>
    </AppShell>
  );
}
