import type { Metadata } from 'next';
import { DM_Mono, Inter } from 'next/font/google';
import { ProvenanceProvider } from '@/components/ProvenanceProvider';
import { WalletContext } from '@/components/WalletContext';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-sans', display: 'swap' });
const mono = DM_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-mono', display: 'swap' });

export const metadata: Metadata = {
  title: 'Lattice',
  description: 'Messy long-tail market data in, tested answers out.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body>
        <WalletContext>
          <ProvenanceProvider>{children}</ProvenanceProvider>
        </WalletContext>
      </body>
    </html>
  );
}
