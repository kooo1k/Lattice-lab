// Wallet sign-in (PF-10): a Sign-In-With-Solana style message, and the session kept in this tab. No accounts: the
// wallet address is the identity, the signature proves control of it, and nothing is ever sent on chain.
import bs58 from 'bs58';

export const SESSION_KEY = 'lattice.auth.v1';
const SESSION_HOURS = 12;

export interface SignInFields {
  domain: string;
  address: string;
  uri: string;
  nonce: string;
  issuedAt: string;
}

/** Plain text the wallet shows before signing. States that it is not a transaction and costs nothing. */
export function signInMessage(f: SignInFields): string {
  return [
    `${f.domain} wants you to sign in with your Solana account:`,
    f.address,
    '',
    'Sign in to Lattice with this wallet. This is not a transaction: it sends nothing on chain, costs no fee and grants no permission to move funds.',
    '',
    `URI: ${f.uri}`,
    'Version: 1',
    `Nonce: ${f.nonce}`,
    `Issued At: ${f.issuedAt}`,
  ].join('\n');
}

/** 16 random bytes, base58. */
export function makeNonce(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return bs58.encode(random(16));
}

export function encodeSignature(sig: Uint8Array): string {
  return bs58.encode(sig);
}

/** "7xKX…gAsU" */
export function shortAddress(a: string): string {
  return a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

/** Base58 public key of 32 bytes: what a Solana address must be. */
export function isSolanaAddress(a: string): boolean {
  try {
    return bs58.decode(a).length === 32;
  } catch {
    return false;
  }
}

export interface Session {
  wallet: string;
  token: string;
  expiresAt: number; // ms
}

export function makeSession(wallet: string, token: string, now = Date.now()): Session {
  return { wallet, token, expiresAt: now + SESSION_HOURS * 3600_000 };
}

/** A stored session, if it is well formed, unexpired and for this wallet. */
export function readSession(raw: string | null, wallet: string | null, now = Date.now()): Session | null {
  if (!raw || !wallet) return null;
  try {
    const s = JSON.parse(raw) as Partial<Session>;
    if (typeof s.wallet !== 'string' || typeof s.token !== 'string' || typeof s.expiresAt !== 'number') return null;
    if (s.wallet !== wallet || s.expiresAt <= now || !s.token) return null;
    return { wallet: s.wallet, token: s.token, expiresAt: s.expiresAt };
  } catch {
    return null;
  }
}

/** What to say when the API refuses or lacks sign-in. */
export function signInError(status: number, message: string): string {
  if (status === 404 || status === 405) return 'The API cannot verify sign-ins yet (POST /auth/solana is not available). You stay connected, read-only.';
  if (status === 401 || status === 403) return 'The API did not accept the signature. Try again; if it repeats, the message may have expired.';
  if (status === 0) return message;
  return `Sign-in failed: ${message}`;
}
