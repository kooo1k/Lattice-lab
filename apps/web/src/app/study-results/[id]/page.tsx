import { notFound } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import { SavedStudyResult } from '@/components/SavedStudyResult';
import { savedStudyPath } from '@/lib/rerun';

export const metadata = { title: 'Saved study · Lattice' };

export default async function SavedStudyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!savedStudyPath(id)) notFound();
  return <AppShell><SavedStudyResult key={id} id={id} /></AppShell>;
}
