import { AppShell } from '@/components/AppShell';
import { RerunResult } from '@/components/SavedStudyResult';
import { parseRerunKey } from '@/lib/rerun';

export const metadata = { title: 'Re-run exactly · Lattice' };

export default async function RerunPage({ searchParams }: { searchParams: Promise<{ key?: string | string[] }> }) {
  const reproKey = parseRerunKey((await searchParams).key);
  return <AppShell><RerunResult key={reproKey} reproKey={reproKey} /></AppShell>;
}
