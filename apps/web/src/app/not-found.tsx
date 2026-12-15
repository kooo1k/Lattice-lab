import Link from 'next/link';
import { BetaNotice } from '@/components/DataAttribution';
import { Logo } from '@/components/Logo';

export const metadata = { title: 'Not found · Lattice' };

export default function NotFound() {
  return (
    <div className="missing-shell">
      <header className="lp-nav"><div className="lp-wrap lp-nav-inner"><Logo /></div></header>
      <main className="page-state">
        <div className="st st-empty">
          <div className="st-title">This page does not exist</div>
          <div className="st-body">The link may be old, or mistyped.</div>
          <div className="st-actions">
            <Link href="/app" className="btn-ghost">Open the workstation</Link>
          </div>
        </div>
      </main>
      <footer className="lp-foot"><div className="lp-wrap lp-foot-inner"><BetaNotice /></div></footer>
    </div>
  );
}
