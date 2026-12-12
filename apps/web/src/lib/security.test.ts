// QA-04 guards over the source: no secret is read on the client, wallet sign-in only ever signs a message, and
// links that open a new tab cannot reach back into the page.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..');

function sources(dir = SRC): { file: string; text: string }[] {
  return readdirSync(dir).flatMap((entry) => {
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) return sources(p);
    if (!/\.(ts|tsx)$/.test(entry) || /\.test\.ts$/.test(entry)) return [];
    return [{ file: path.relative(SRC, p), text: readFileSync(p, 'utf8') }];
  });
}

describe('client security', () => {
  const files = sources();

  it('reads no environment variable except public NEXT_PUBLIC_ ones', () => {
    const reads = files.flatMap(({ file, text }) => [...text.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => `${file}: ${m[1]}`));
    expect(reads.filter((r) => !/: NEXT_PUBLIC_/.test(r))).toEqual([]);
  });

  it('never asks the wallet for a transaction: sign-in signs a message only', () => {
    const tx = /\b(signTransaction|signAllTransactions|sendTransaction|signAndSendTransaction|sendRawTransaction)\b/;
    expect(files.filter(({ text }) => tx.test(text)).map((f) => f.file)).toEqual([]);
    const ctx = files.find((f) => f.file.endsWith('WalletContext.tsx'))!;
    expect(ctx.text).toMatch(/const \{ publicKey, signMessage, connected \} = useWallet\(\)/);
  });

  it('opens new tabs only with rel="noopener noreferrer"', () => {
    const bad = files.flatMap(({ file, text }) =>
      [...text.matchAll(/<a\b[^>]*?target=["{']*_blank[^>]*>/gs)].filter((m) => !/rel=["'][^"']*noopener[^"']*noreferrer/.test(m[0])).map(() => file),
    );
    expect(bad).toEqual([]);
    expect(files.filter(({ text }) => /window\.open\(/.test(text)).map((f) => f.file)).toEqual([]);
  });

  it('injects no raw HTML', () => {
    expect(files.filter(({ text }) => /dangerouslySetInnerHTML/.test(text)).map((f) => f.file)).toEqual([]);
  });
});
