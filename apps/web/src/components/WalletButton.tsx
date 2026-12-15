'use client';

// PF-01 / PF-10 in the header: connect a Solana wallet read-only, then optionally sign in by signing a message.
import { WalletReadyState } from '@solana/wallet-adapter-base';
import { useWallet } from '@solana/wallet-adapter-react';
import { useEffect, useRef, useState } from 'react';
import { shortAddress } from '@/lib/siws';
import { NEEDS_ENGINE } from '@/lib/engineMode';
import { useEngineOffline } from './EngineBoundary';
import { useAuth } from './WalletContext';

export function WalletButton() {
  const offline = useEngineOffline();
  const { wallets, wallet, select, connect, disconnect, connecting, connected, publicKey } = useWallet();
  const { session, signIn, canSign, start, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const address = publicKey?.toBase58() ?? null;
  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // select() only changes the wallet; connect once the selection has taken effect.
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    if (!pending || wallet?.adapter.name !== pending || connected || connecting) return;
    setPending(null);
    connect()
      .then(() => setOpen(false))
      .catch((e: Error) => setError(/reject|denied|cancel/i.test(e.message) ? 'You declined to connect. Nothing changed.' : e.message || 'The wallet did not connect.'));
  }, [pending, wallet, connected, connecting, connect]);

  const choose = (name: string) => {
    setError(null);
    setPending(name);
    if (wallet?.adapter.name !== name) select(name as Parameters<typeof select>[0]);
  };

  const label = connecting ? 'Connecting…' : connected && address ? shortAddress(address) : 'Connect wallet';
  return (
    <div className="wallet" ref={ref}>
      <button
        type="button"
        className={`wallet-btn${connected ? ' is-connected' : ''}${session ? ' is-signed' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        disabled={offline}
        title={offline ? NEEDS_ENGINE : connected && address ? address : 'Connect a Solana wallet, read-only'}
      >
        {wallet?.adapter.icon && connected ? (
          <WalletIcon src={wallet.adapter.icon} size={14} />
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 7V5a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-4a2 2 0 0 0 0 4h4v2a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6" />
          </svg>
        )}
        <span className="mono">{label}</span>
        {session && <span className="wallet-signed">signed in</span>}
      </button>
      {open && (
        <div className="wallet-menu" role="menu" aria-label="Wallet">
          {!connected ? (
            <>
              <div className="wallet-note">Read-only. Lattice reads your address and never asks for a transaction.</div>
              {installed.length ? (
                installed.map((w) => (
                  <button key={w.adapter.name} type="button" role="menuitem" className="wallet-item" onClick={() => choose(w.adapter.name)}>
                    {w.adapter.icon && <WalletIcon src={w.adapter.icon} size={18} />}
                    {w.adapter.name}
                  </button>
                ))
              ) : (
                <div className="wallet-empty">
                  No Solana wallet found in this browser. Install{' '}
                  <a href="https://phantom.com/download" target="_blank" rel="noopener noreferrer">
                    Phantom
                  </a>{' '}
                  or{' '}
                  <a href="https://solflare.com/download" target="_blank" rel="noopener noreferrer">
                    Solflare
                  </a>
                  , then reload.
                </div>
              )}
            </>
          ) : (
            <>
              <div className="wallet-addr mono">{address}</div>
              <div className="wallet-note">
                {wallet?.adapter.name} · connected read-only{session ? ' · signed in for this tab' : ''}
              </div>
              <button
                type="button"
                role="menuitem"
                className="wallet-item"
                onClick={() => {
                  if (address)
                    void navigator.clipboard
                      .writeText(address)
                      .then(() => setCopied(true))
                      .catch(() => setError('The browser refused the clipboard.'));
                }}
              >
                {copied ? 'Copied' : 'Copy address'}
              </button>
              {session ? (
                <button type="button" role="menuitem" className="wallet-item" onClick={signOut}>
                  Sign out
                </button>
              ) : canSign ? (
                <button
                  type="button"
                  role="menuitem"
                  className="wallet-item primary"
                  disabled={signIn.status === 'signing' || signIn.status === 'verifying'}
                  onClick={() => void start()}
                >
                  {signIn.status === 'signing' ? 'Check your wallet…' : signIn.status === 'verifying' ? 'Verifying…' : 'Sign in with this wallet'}
                  <span className="small">signs a message; no transaction, no fee, no account</span>
                </button>
              ) : (
                <div className="wallet-note">This wallet cannot sign messages, so it stays connected read-only.</div>
              )}
              <button
                type="button"
                role="menuitem"
                className="wallet-item"
                onClick={() => {
                  signOut();
                  void disconnect();
                  setOpen(false);
                }}
              >
                Disconnect
              </button>
            </>
          )}
          <div aria-live="polite" className="wallet-error">
            {error ?? (signIn.status === 'error' ? signIn.message : '')}
          </div>
        </div>
      )}
    </div>
  );
}

/** The wallet's own icon, a data: URI it supplies, so next/image has nothing to optimise. */
function WalletIcon({ src, size }: { src: string; size: number }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" width={size} height={size} />;
}
