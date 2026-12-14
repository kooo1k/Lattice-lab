'use client';

// App shell (UI-02), as in the Flowstep screens (docs/design/v4): the page scrolls. A top bar with the logo, the page
// navigation, the search and command bar, live status, the Sample badge, the wallet and the light/dark toggle; on
// workspace pages a row of workspace tabs with the data credit. A footer with sources, last refresh, API calls and
// freshness, and the chart library credit.
import type { SourceHealth } from '@contracts';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { staleItems } from '@/lib/freshness';
import { anySample, feedLabel, hasCoinGecko, plainError, SOURCE_LABEL, sourcesOf, summarizeSources } from '@/lib/provenance';
import { formatClock, formatDay } from '@/lib/time';
import { setThemeMode, useThemeMode } from '@/lib/themeMode';
import { ApiCallsButton } from './ApiCallsPanel';
import { useProvenance, useProvenanceUsage } from './ProvenanceProvider';
import { WalletButton } from './WalletButton';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

function Logo() {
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
      Lattice
    </Link>
  );
}

/** The page navigation, in the design's order. Workstation covers every workspace except On-chain. The Notebook is
 * on the roadmap, so its tab is hidden; the Ledger has no tab in the design and sits after Backtest. */
export const NAV = [
  { href: '/app', label: 'Workstation' },
  { href: '/backtest', label: 'Backtest' },
  { href: '/ledger', label: 'Ledger' },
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
      <input name="commandBar" aria-label="Command bar" placeholder="Search series, studies…" disabled title="Search works inside a workspace" />
    </label>
  );
}

// ---------- live status ----------

function LiveStatus() {
  const [sources, setSources] = useState<SourceHealth[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // In snapshot mode the API serves a recorded capture: the sources read as degraded because they are not live.
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .health()
      .then((h) => alive && setSnapshotAt(h.dataMode === 'snapshot' && h.snapshotAt ? h.snapshotAt : null))
      .catch(() => undefined);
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
  if (snapshotAt)
    return (
      <span className="live" title={`The API serves a recorded snapshot of CoinGecko and FRED data captured ${formatDay(snapshotAt, false)} ${formatClock(snapshotAt)}. No live requests are made.`}>
        <span className="dot dot-idle" aria-hidden="true" />
        <span className="live-text">Snapshot · {formatDay(snapshotAt, false)}</span>
      </span>
    );
  const s = summarizeSources(sources);
  const detail = sources.map((x) => `${SOURCE_LABEL[x.source] ?? x.source}: ${x.status.replace('_', ' ')}${x.feeds.length ? ` (${x.feeds.join(', ')})` : ''}`).join('\n');
  const label = s.total > 0 && s.live === s.total ? 'Live' : s.label;
  return (
    <span className="live" title={detail}>
      <span className={`dot dot-${s.tone}`} aria-hidden="true" />
      <span className="live-text">{label}</span>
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
            <ThemeToggle />
          </div>
        </div>
        {workspace && (
          <div className="header-ws">
            <div className="header-ws-inner">
              <WorkspaceSwitcher active={workspace} />
              <DataCredit />
            </div>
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
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <ellipse cx="12" cy="5" rx="8" ry="3" />
        <path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
      </svg>
      Data by CoinGecko API{last ? ` · Updated ${formatClock(last)}` : ''}
    </span>
  );
}

/** Light and dark: starts from the system setting; a click switches and remembers the choice. */
function ThemeToggle() {
  const mode = useThemeMode();
  const next = mode === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="theme-toggle" onClick={() => setThemeMode(next)} aria-label={`Switch to ${next} mode`} title={`Switch to ${next} mode`}>
      {mode === 'dark' ? (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />
        </svg>
      )}
    </button>
  );
}
