import Link from 'next/link';

export function Logo() {
  return (
    <Link href="/" className="logo" aria-label="Lattice home">
      <span className="logo-mark" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="6" cy="6" r="2.5" />
          <circle cx="18" cy="6" r="2.5" />
          <circle cx="12" cy="18" r="2.5" />
          <path d="M6 8.5v1.5a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V8.5M12 13v2.5" />
        </svg>
      </span>
      <span className="logo-name">Lattice</span>
      <span className="logo-beta">Beta</span>
    </Link>
  );
}
