import { AppShell } from '@/components/AppShell';
import { BacktestPage } from '@/components/BacktestPage';

export const metadata = { title: 'Backtest · Lattice' };

export default function Backtest() {
  return (
    <AppShell>
      <BacktestPage />
    </AppShell>
  );
}
