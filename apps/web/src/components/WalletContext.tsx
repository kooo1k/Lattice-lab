'use client';

// PF-01: read-only wallet connection. Wallets that implement the Wallet Standard (Phantom, Solflare, Backpack, ...)
// are detected automatically; no adapters are bundled and no RPC connection is opened. PF-10 sign-in lives here too.
import { WalletProvider, useWallet } from '@solana/wallet-adapter-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, api } from '@/lib/api';
import { encodeSignature, makeNonce, makeSession, readSession, SESSION_KEY, signInError, signInMessage, type Session } from '@/lib/siws';
import { useEngineOffline } from './EngineBoundary';

type SignIn = { status: 'idle' } | { status: 'signing' } | { status: 'verifying' } | { status: 'error'; message: string };

interface AuthState {
  session: Session | null;
  signIn: SignIn;
  canSign: boolean;
  start: () => Promise<void>;
  signOut: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function WalletContext({ children }: { children: ReactNode }) {
  const offline = useEngineOffline();
  const onError = useCallback(() => {
    /* surfaced by the button from wallet state; the adapter would otherwise log to the console */
  }, []);
  return (
    <WalletProvider wallets={[]} autoConnect={!offline} onError={onError} localStorageKey="lattice.walletName">
      <AuthProvider>{children}</AuthProvider>
    </WalletProvider>
  );
}

function AuthProvider({ children }: { children: ReactNode }) {
  const { publicKey, signMessage, connected } = useWallet();
  const address = publicKey?.toBase58() ?? null;
  const [session, setSession] = useState<Session | null>(null);
  const [signIn, setSignIn] = useState<SignIn>({ status: 'idle' });

  // A session belongs to one wallet; switching or disconnecting ends it.
  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = window.sessionStorage.getItem(SESSION_KEY);
    } catch {
      raw = null;
    }
    setSession(connected ? readSession(raw, address) : null);
    setSignIn({ status: 'idle' });
  }, [address, connected]);

  const start = useCallback(async () => {
    if (!address || !signMessage) return;
    setSignIn({ status: 'signing' });
    let issuedAt: string;
    try {
      // Sign-in freshness uses the web server's clock. A market snapshot has no bearing on a signature's lifetime.
      const time = await fetch('/', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(8000) });
      const stamp = Date.parse(time.headers.get('Date') ?? '');
      if (!time.ok || !Number.isFinite(stamp)) throw new Error('No server date');
      issuedAt = new Date(stamp).toISOString();
    } catch {
      setSignIn({ status: 'error', message: 'Could not confirm the current time for sign-in.' });
      return;
    }
    const message = signInMessage({
      domain: window.location.host,
      address,
      uri: window.location.origin,
      nonce: makeNonce(),
      issuedAt,
    });
    let signature: string;
    try {
      signature = encodeSignature(await signMessage(new TextEncoder().encode(message)));
    } catch (e) {
      const m = (e as Error).message || 'The wallet did not sign.';
      setSignIn({ status: 'error', message: /reject|denied|cancel/i.test(m) ? 'You declined to sign. Nothing changed.' : m });
      return;
    }
    setSignIn({ status: 'verifying' });
    try {
      const { token } = await api.authSolana({ wallet: address, message, signature });
      const s = makeSession(address, token);
      try {
        window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
      } catch {
        /* the session still holds for this page */
      }
      setSession(s);
      setSignIn({ status: 'idle' });
    } catch (e) {
      const err = e instanceof ApiError ? e : null;
      setSignIn({ status: 'error', message: signInError(err?.status ?? 0, (e as Error).message) });
    }
  }, [address, signMessage]);

  const signOut = useCallback(() => {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      /* nothing stored */
    }
    setSession(null);
    setSignIn({ status: 'idle' });
  }, []);

  const value = useMemo<AuthState>(() => ({ session, signIn, canSign: !!signMessage, start, signOut }), [session, signIn, signMessage, start, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(AuthContext);
  if (!v) throw new Error('useAuth outside WalletContext');
  return v;
}
