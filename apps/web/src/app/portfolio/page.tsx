import { AppShell } from '@/components/AppShell';
import { PortfolioPage } from '@/components/PortfolioPage';

export const metadata = { title: 'Portfolio · Lattice' };

export default function Portfolio() {
  return <AppShell><PortfolioPage /></AppShell>;
}
