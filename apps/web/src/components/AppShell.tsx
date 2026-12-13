'use client';

// App shell (UI-02, v4 design): the page scrolls. A header with the logo, the page navigation, the search and
// command bar, live status, the Sample badge and the wallet; on workspace pages a second row with the workspace tabs
// and the data credit. A footer with sources, last refresh, API calls and freshness, and the chart library credit.
import type { SourceHealth } from '@contracts';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { staleItems } from '@/lib/freshness';
import { anySample, feedLabel, hasCoinGecko, plainError, SOURCE_LABEL, sourcesOf, summarizeSources } from '@/lib/provenance';
import { formatClock } from '@/lib/time';
import { ApiCallsButton } from './ApiCallsPanel';
import { useProvenance, useProvenanceUsage } from './ProvenanceProvider';
import { WalletButton } from './WalletButton';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

function Logo() {
  return (
    <Link href="/" className="logo" aria-label="Lattice home">
      <span className="logo-mark" aria-hidden="true">
        L
      </span>
      Lattice
    </Link>
  );
}

/** The page navigation, in the design's order. Workstation covers every workspace except On-chain. */
export const NAV = [
  { href: '/app', label: 'Workstation' },
  { href: '/backtest', label: 'Backtest' },
  { href: '/ledger', label: 'Ledger' },
  { href: '/notebook', label: 'Notebook' },
  { href: '/lab', label: 'Lab' },
  { href: '/app/regime-map', label: 'Regime map' },
  { href: '/app/onchain', label: 'On-chain' },
  { href: '/sources', label: 'Sources' },
] as const;

/** Which navigation entry a path belongs to. */
export function navFor(path: string): string | null {
  if (path === '/app/regime-map' || path.startsWith('/app/regime-map/')) return '/app/regime-map';
  if (path === '/app/onchain') return '/app/onchain';
  if (path === '/app' || path.startsWith('/app/')) return '/app';
  const hit = NAV.find((n) => path === n.href || path.startsWith(`${n.href}/`));
  return hit ? hit.href : null;
}

function PageNav() {
  const current = navFor(usePathname() ?? '');
  return (
    <nav aria-label="Pages" className="page-nav">
      {NAV.map((p) => (
        <Link key={p.href} href={p.href} className="nav-link" aria-current={current === p.href ? 'page' : undefined}>
          {p.label}
        </Link>
      ))}
    </nav>
  );
}

/** Placeholder on pages without a command bar. */
function CommandBarPlaceholder() {
  return (
    <label className="cmdbar is-idle">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="cmd-icon">
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
      <input aria-label="Command bar" placeholder="Search series or commands in a workspace" disabled />
    </label>
  );
}

// ---------- live status ----------

function LiveStatus() {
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

  if (error)
    return (
      <span className="live" title={plainError(error)}>
        <span className="dot dot-down" aria-hidden="true" />
        Offline
      </span>
    );
  if (!sources)
    return (
      <span className="live muted">
        <span className="dot dot-idle" aria-hidden="true" />
        Checking…
      </span>
    );
  const s = summarizeSources(sources);
  const detail = sources.map((x) => `${SOURCE_LABEL[x.source] ?? x.source}: ${x.status.replace('_', ' ')}${x.feeds.length ? ` (${x.feeds.join(', ')})` : ''}`).join('\n');
  const label = s.total > 0 && s.live === s.total ? 'Live' : s.label;
  return (
    <span className="live" title={detail}>
      <span className={`dot dot-${s.tone}`} aria-hidden="true" />
      {label}
    </span>
  );
}

function SampleBadge() {
  const provs = useProvenance();
  if (!anySample(provs)) return null;
  return (
    <span className="badge-sample" title="Some numbers on screen come from sample fixtures, not live data.">
      Sample data
    </span>
  );
}

// ---------- status bar ----------

function StatusBar() {
  const provs = useProvenance();
  const credit = (
    <a className="sb-credit" href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noopener noreferrer">
      Charts: TradingView Lightweight Charts
    </a>
  );
  if (provs.length === 0)
    return (
      <footer className="statusbar">
        <span className="sb-right">{credit}</span>
      </footer>
    );
  const cgFeeds = [...new Set(provs.filter((p) => p.source === 'coingecko').map(feedLabel))];
  const others = sourcesOf(provs)
    .filter((s) => s !== 'coingecko' && s !== 'derived')
    .map((s) => {
      const feeds = [...new Set(provs.filter((p) => p.source === s).map(feedLabel))];
      return `${SOURCE_LABEL[s] ?? s}${feeds.length ? ` · ${feeds.join(', ')}` : ''}`;
    });
  let lastFetch: string | null = null;
  for (const p of provs) if (!lastFetch || Date.parse(p.fetchedAt) > Date.parse(lastFetch)) lastFetch = p.fetchedAt;
  return (
    <footer className="statusbar">
      {hasCoinGecko(provs) && <span className="cg">Data by CoinGecko API{cgFeeds.length ? ` · ${cgFeeds.join(', ')}` : ''}</span>}
      {others.map((o) => (
        <span key={o}>{o}</span>
      ))}
      {lastFetch && <span>Last refresh {formatClock(lastFetch)}</span>}
      <ApiCallsButton />
      <span className="sb-right">
        <StaleSummary />
        {anySample(provs) && <span>sample data</span>}
        {credit}
      </span>
    </footer>
  );
}

/** TR-02: how many things on screen show data older than their source's rhythm allows, and which. */
function StaleSummary() {
  const usage = useProvenanceUsage();
  const stale = staleItems(usage);
  if (!stale.length) return <span>All data fresh</span>;
  return (
    <span className="stale-tag sb-stale" role="status" title={stale.map((s) => `${s.usedBy}: ${s.freshness.reason}`).join('\n')}>
      {stale.length} stale
    </span>
  );
}

export function AppShell({
  workspace,
  commandBar,
  children,
}: {
  workspace?: string;
  commandBar?: ReactNode;
  /** Kept for callers; every v4 page scrolls as one. */
  scroll?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={workspace ? 'shell shell-scroll has-ws' : 'shell shell-scroll'}>
      <header className="header">
        <div className="header-main">
          <Logo />
          <PageNav />
          <div className="header-right">
            {commandBar ?? <CommandBarPlaceholder />}
            <LiveStatus />
            <SampleBadge />
            <WalletButton />
          </div>
        </div>
        {workspace && (
          <div className="header-ws">
            <WorkspaceSwitcher active={workspace} />
            <DataCredit />
          </div>
        )}
      </header>
      <div className="shell-body">{children}</div>
      <StatusBar />
    </div>
  );
}

/** "Data by CoinGecko API" and the last refresh, beside the workspace tabs, whenever CoinGecko data is on screen. */
function DataCredit() {
  const provs = useProvenance();
  if (!hasCoinGecko(provs)) return null;
  let last: string | null = null;
  for (const p of provs) if (!last || Date.parse(p.fetchedAt) > Date.parse(last)) last = p.fetchedAt;
  return (
    <span className="ws-credit">
      Data by CoinGecko API{last ? ` · Updated ${formatClock(last)}` : ''}
    </span>
  );
}
