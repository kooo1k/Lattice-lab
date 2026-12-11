import { AppShell } from '@/components/AppShell';

export const metadata = { title: 'Hypothesis lab · Lattice' };

export default function LabPage() {
  return (
    <AppShell>
      <div className="state">
        <h1 className="state-title">Hypothesis lab</h1>
        <p className="muted">Type a claim and Lattice will test it. This screen is not built yet.</p>
      </div>
    </AppShell>
  );
}
