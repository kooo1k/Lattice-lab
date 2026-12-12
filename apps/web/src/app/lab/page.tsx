import { AppShell } from '@/components/AppShell';
import { State } from '@/components/State';

export const metadata = { title: 'Hypothesis lab · Lattice' };

export default function LabPage() {
  return (
    <AppShell>
      <State kind="empty" title="Hypothesis lab is coming" action={{ label: 'Back to the workstation', href: '/app' }}>
        Type a claim, such as “weekend trading in tokenized NVDA predicts Monday’s open”, and Lattice will test it. Until then, the
        weekend-gap lens in the workstation shows that test.
      </State>
    </AppShell>
  );
}
