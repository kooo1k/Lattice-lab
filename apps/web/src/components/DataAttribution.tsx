import type { ReactNode } from 'react';

export function DataAttribution() {
  return (
    <span className="data-attribution">
      Data by <a href="https://www.coingecko.com/en/api">CoinGecko API</a> · <a href="https://fred.stlouisfed.org">FRED</a>
    </span>
  );
}

export function ChartAttribution() {
  return (
    <a className="sb-credit" href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noopener noreferrer">
      Charts: TradingView Lightweight Charts
    </a>
  );
}
export function BetaNotice() {
  return <p className="beta-notice">Lattice is in beta. Results are statistical research, not investment advice.</p>;
}

export function FooterDetails({ children }: { children?: ReactNode }) {
  return (
    <>
      <div className="footer-credits">
        <DataAttribution />
        <span aria-hidden="true">·</span>
        <ChartAttribution />
        {children && <><span aria-hidden="true">·</span>{children}</>}
      </div>
      <BetaNotice />
    </>
  );
}
