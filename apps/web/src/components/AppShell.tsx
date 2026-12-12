'use client';

// App shell (UI-02, v2 design): one screen, no page scroll. Header with workspace and page tabs, the command bar,
// a two-instrument ticker, live status, the Sample badge and the wallet; a status bar with sources, last refresh,
// API calls and freshness. Panels inside scroll on their own.
import type { Instrument, SourceHealth } from '@contracts';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { provenanceTitle, staleItems } from '@/lib/freshness';
import { anySample, feedLabel, hasCoinGecko, plainError, SOURCE_LABEL, sourcesOf, summarizeSources } from '@/lib/provenance';
import { tickerQuote, type TickerQuote } from '@/lib/ticker';
import { formatClock, lastDays } from '@/lib/time';
import { ApiCallsButton } from './ApiCallsPanel';
import { useProvenance, useProvenanceUsage, useReportProvenance } from './ProvenanceProvider';
import { WalletButton } from './WalletButton';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

function Logo() {
  return (
    <Link href="/" className="logo" aria-label="Lattice home">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" strokeWidth="1.8" aria-hidden="true">
        <path d="M4 4h16v16H4z" />
        <path d="M4 12h16M12 4v16" />
      </svg>
      Lattice
    </Link>
  );
}

/** Pages that sit beside the workspaces in the header. */
const PAGES = [
  { href: '/app/regime-map', label: 'Regime map' },
  { href: '/lab', label: 'Hypothesis lab' },
] as const;

function PageTabs() {
  const path = usePathname();
  return (
    <nav aria-label="Pages" className="page-tabs">
      {PAGES.map((p) => (
        <Link key={p.href} href={p.href} className="tab-btn" aria-current={path === p.href ? 'page' : undefined}>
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
      <input aria-label="Command bar" placeholder="Commands work inside a workspace" disabled />
    </label>
  );
}

// ---------- ticker ----------

const TICKER_IDS = ['nvdax', 'us10y_real'];

function useTicker(): TickerQuote[] {
  const [quotes, setQuotes] = useState<TickerQuote[]>([]);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const instruments: Instrument[] = await api.instruments();
        const wanted = TICKER_IDS.map((id) => instruments.find((i) => i.id === id)).filter((i): i is Instrument => !!i);
        const range = lastDays(14);
        const out = await Promise.all(
          wanted.map(async (inst) => {
            const field = inst.calendar === 'release' ? 'level' : 'price';
            const [series] = await api.series({ ids: [inst.id], field, freq: '1d', ...range });
            return series ? tickerQuote(inst, series) : null;
          }),
        );
        if (alive) setQuotes(out.filter((q): q is TickerQuote => q != null));
      } catch {
        if (alive) setQuotes([]);
      }
    };
    void load();
    const id = setInterval(load, 5 * 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  return quotes;
}

function Ticker() {
  const quotes = useTicker();
  const groups = useMemo(() => quotes.map((q) => ({ usedBy: `Header · ${q.symbol}`, provenance: [q.provenance] })), [quotes]);
  useReportProvenance('header-ticker', groups);
  return (
    <>
      {quotes.map((q) => (
        <span key={q.symbol} className="tick" title={provenanceTitle([q.provenance])}>
          <span className="tick-sym">{q.symbol}</span> <span className="tick-val">{q.value}</span>
          {q.change && <span className={`tick-chg ${q.change.dir}`}> {q.change.text}</span>}
        </span>
      ))}
    </>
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
  scroll = false,
  children,
}: {
  workspace?: string;
  commandBar?: ReactNode;
  /** The page scrolls as one (the workstation); otherwise the shell fits the window and panels scroll inside. */
  scroll?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={scroll ? 'shell shell-scroll' : 'shell'}>
      <header className="header">
        <Logo />
        <div className="header-tabs">
          <WorkspaceSwitcher active={workspace} />
          <span className="tabs-sep" aria-hidden="true" />
          <PageTabs />
        </div>
        {commandBar ?? <CommandBarPlaceholder />}
        <div className="header-right">
          <Ticker />
          <LiveStatus />
          <SampleBadge />
          <WalletButton />
        </div>
      </header>
      <div className="shell-body">{children}</div>
      <StatusBar />
    </div>
  );
}
