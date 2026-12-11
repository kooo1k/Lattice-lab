'use client';

// App shell (UI-02): header, workspace tabs, command bar slot, Hypothesis lab button, sources status, Sample data badge.
import type { SourceHealth } from '@contracts';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { anySample, hasCoinGecko, latestAsOf, SOURCE_LABEL, sourcesOf, summarizeSources } from '@/lib/provenance';
import { formatClock } from '@/lib/time';
import { useProvenance } from './ProvenanceProvider';

export interface WorkspaceTab {
  id: string;
  label: string;
  href?: string; // absent: not built yet, shown disabled
}

const WORKSPACES: WorkspaceTab[] = [
  { id: 'macro', label: 'Macro liquidity', href: '/app' },
  { id: 'onchain', label: 'On-chain Solana' },
];

function Logo() {
  return (
    <Link href="/app" className="logo" aria-label="Lattice home">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#4C8DFF" strokeWidth="1.8" aria-hidden="true">
        <circle cx="5" cy="6" r="2.2" />
        <circle cx="19" cy="6" r="2.2" />
        <circle cx="12" cy="18" r="2.2" />
        <path d="M7 6.5h10M6.2 8l4.7 8M17.8 8l-4.7 8" />
      </svg>
      Lattice
    </Link>
  );
}

function WorkspaceTabs({ active }: { active?: string }) {
  return (
    <nav aria-label="Workspaces" className="ws-tabs">
      {WORKSPACES.map((w) =>
        w.href ? (
          <Link key={w.id} href={w.href} className="ws-tab" aria-current={active === w.id ? 'page' : undefined}>
            {w.label}
          </Link>
        ) : (
          <button key={w.id} type="button" className="ws-tab" disabled title="Not built yet">
            {w.label}
          </button>
        ),
      )}
      <button type="button" className="ws-tab ws-add" aria-label="New workspace" disabled title="Not built yet">
        +
      </button>
    </nav>
  );
}

/** Placeholder until the command bar (BL-06) fills this slot. */
function CommandBarPlaceholder() {
  return (
    <label className="cmdbar">
      <span className="mono accent" aria-hidden="true">
        λ
      </span>
      <input
        aria-label="Command bar"
        className="mono"
        placeholder="add rolling beta BTC ~ US10Y_real 60D · test granger"
        disabled
        title="The command bar is not built yet"
      />
      <kbd className="mono">⌘K</kbd>
    </label>
  );
}

function SourcesStatus() {
  const [sources, setSources] = useState<SourceHealth[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .sources()
        .then((s) => {
          if (!alive) return;
          setSources(s);
          setError(null);
        })
        .catch((e) => alive && setError(describeError(e)));
    load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (error) {
    return (
      <span className="sources" title={error}>
        <span className="dot dot-down" aria-hidden="true" />
        Sources unavailable
      </span>
    );
  }
  if (!sources) {
    return (
      <span className="sources muted">
        <span className="dot dot-idle" aria-hidden="true" />
        Checking sources…
      </span>
    );
  }
  const s = summarizeSources(sources);
  const detail = sources
    .map((x) => `${SOURCE_LABEL[x.source] ?? x.source}: ${x.status.replace('_', ' ')}${x.feeds.length ? ` (${x.feeds.join(', ')})` : ''}`)
    .join('\n');
  return (
    <span className="sources" title={detail}>
      <span className={`dot dot-${s.tone}`} aria-hidden="true" />
      {s.label}
    </span>
  );
}

function SampleBadge() {
  const provs = useProvenance();
  if (!anySample(provs)) return null;
  return (
    <span className="badge-sample" title="Some numbers on screen come from synthetic fixtures (provenance.sample = true), not live data.">
      Sample data
    </span>
  );
}

function StatusBar() {
  const provs = useProvenance();
  if (provs.length === 0) return <footer className="statusbar" />;
  const asOf = latestAsOf(provs);
  const others = sourcesOf(provs)
    .filter((s) => s !== 'coingecko')
    .map((s) => SOURCE_LABEL[s] ?? s);
  return (
    <footer className="statusbar mono">
      {hasCoinGecko(provs) && <span className="cg">Data by CoinGecko API</span>}
      {others.length > 0 && <span>{others.join(' · ')}</span>}
      {asOf && <span>as of {formatClock(asOf)}</span>}
    </footer>
  );
}

export function AppShell({
  workspace,
  commandBar,
  children,
}: {
  workspace?: string;
  commandBar?: ReactNode;
  children: ReactNode;
}) {
  const path = usePathname();
  return (
    <div className="shell">
      <header className="header">
        <Logo />
        <WorkspaceTabs active={workspace} />
        {commandBar ?? <CommandBarPlaceholder />}
        <Link href="/lab" className="btn-lab" aria-current={path === '/lab' ? 'page' : undefined}>
          Hypothesis lab
        </Link>
        <div className="header-right">
          <SourcesStatus />
          <SampleBadge />
        </div>
      </header>
      <div className="shell-body">{children}</div>
      <StatusBar />
    </div>
  );
}
