import type { Metadata } from 'next';
import Script from 'next/script';
import { Geist_Mono, Inter } from 'next/font/google';
import { ProvenanceProvider } from '@/components/ProvenanceProvider';
import { WalletContext } from '@/components/WalletContext';
import { VisitorSession } from '@/components/VisitorSession';
import { EngineBoundary } from '@/components/EngineBoundary';
import { THEME_BOOT } from '@/lib/themeBoot';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-sans', display: 'swap' });
const mono = Geist_Mono({ subsets: ['latin'], variable: '--font-mono', display: 'swap' });

export const metadata: Metadata = {
  title: 'Lattice',
  description: 'Research workstation for crypto, tokenized stocks and Solana pools, on CoinGecko and FRED data.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // The theme attribute is set before the first paint by THEME_BOOT, so the server's markup differs from it.
    <html lang="en" className={`${inter.variable} ${mono.variable}`} suppressHydrationWarning>
      <body>
        <Script id="theme-boot" strategy="beforeInteractive">
          {THEME_BOOT}
        </Script>
        <EngineBoundary>
          <WalletContext>
            <VisitorSession />
            <ProvenanceProvider>{children}</ProvenanceProvider>
          </WalletContext>
        </EngineBoundary>
      </body>
    </html>
  );
}
