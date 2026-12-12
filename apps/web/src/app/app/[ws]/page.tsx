import { Workstation } from '@/components/Workstation';

export const metadata = { title: 'Workstation · Lattice' };

export default async function WorkspacePage({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params;
  // key: a fresh workstation per workspace, so nothing carries over when switching.
  return <Workstation key={ws} workspaceId={ws} />;
}
