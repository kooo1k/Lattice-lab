import Link from 'next/link';

export const metadata = { title: 'Not found · Lattice' };

export default function NotFound() {
  return (
    <main className="page-state">
      <div className="st st-empty">
        <div className="st-title">This page does not exist</div>
        <div className="st-body">The link may be old, or mistyped.</div>
        <div className="st-actions">
          <Link href="/app" className="btn-ghost">
            Open the workstation
          </Link>
        </div>
      </div>
    </main>
  );
}
