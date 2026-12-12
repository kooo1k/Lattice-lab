import { describe, expect, it } from 'vitest';
import { encodeSignature, isSolanaAddress, makeNonce, makeSession, readSession, shortAddress, signInError, signInMessage } from './siws';

const ADDR = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

describe('wallet sign-in (PF-10)', () => {
  it('builds a message that names the wallet and says it is not a transaction', () => {
    const m = signInMessage({ domain: 'localhost:3000', address: ADDR, uri: 'http://localhost:3000', nonce: 'abc', issuedAt: '2026-12-12T00:00:00.000Z' });
    const lines = m.split('\n');
    expect(lines[0]).toBe('localhost:3000 wants you to sign in with your Solana account:');
    expect(lines[1]).toBe(ADDR);
    expect(m).toMatch(/not a transaction/);
    expect(m).toMatch(/no fee/);
    expect(lines.slice(-4)).toEqual(['URI: http://localhost:3000', 'Version: 1', 'Nonce: abc', 'Issued At: 2026-12-12T00:00:00.000Z']);
  });

  it('makes base58 nonces and signatures', () => {
    expect(makeNonce(() => new Uint8Array(16))).toBe('1111111111111111');
    expect(makeNonce()).toMatch(/^[1-9A-HJ-NP-Za-km-z]{16,23}$/);
    expect(encodeSignature(new Uint8Array([0, 0, 1]))).toBe('112');
  });

  it('checks and shortens addresses', () => {
    expect(isSolanaAddress(ADDR)).toBe(true);
    expect(isSolanaAddress('not-base58-0OIl')).toBe(false);
    expect(isSolanaAddress('111')).toBe(false);
    expect(shortAddress(ADDR)).toBe('7xKX…gAsU');
  });

  it('keeps a session only for the same wallet until it expires', () => {
    const now = 1_000_000;
    const raw = JSON.stringify(makeSession(ADDR, 'tok', now));
    expect(readSession(raw, ADDR, now + 1)?.token).toBe('tok');
    expect(readSession(raw, 'other', now)).toBeNull();
    expect(readSession(raw, ADDR, now + 13 * 3600_000)).toBeNull();
    expect(readSession('{bad', ADDR, now)).toBeNull();
    expect(readSession(raw, null, now)).toBeNull();
  });

  it('explains a missing or refusing API', () => {
    expect(signInError(404, 'x')).toMatch(/cannot verify sign-ins yet.*read-only/);
    expect(signInError(401, 'x')).toMatch(/did not accept/);
    expect(signInError(0, 'Cannot reach the API')).toBe('Cannot reach the API');
  });

  it('builds exactly the message POST /auth/solana verifies', () => {
    // The pattern in services/api/app/auth.py: domain line, wallet, the Lattice line, URI, version, nonce, issued-at.
    const API = new RegExp(
      '^(?<domain>[^\\n]+) wants you to sign in with your Solana account:\\n(?<wallet>[^\\n]+)\\n\\nSign in to Lattice with this wallet\\.[^\\n]*\\n\\n' +
        'URI: (?<uri>[^\\n]+)\\nVersion: 1\\nNonce: (?<nonce>[A-Za-z0-9]{16,64})\\nIssued At: (?<issued>[^\\n]+)$',
    );
    const nonce = makeNonce();
    const m = signInMessage({ domain: 'localhost:3000', address: ADDR, uri: 'http://localhost:3000', nonce, issuedAt: '2026-12-12T00:00:00.000Z' }).match(API);
    expect(m?.groups).toMatchObject({ domain: 'localhost:3000', wallet: ADDR, uri: 'http://localhost:3000', nonce, issued: '2026-12-12T00:00:00.000Z' });
  });
});
