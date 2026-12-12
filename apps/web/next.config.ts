import path from 'node:path';
import type { NextConfig } from 'next';
import { REDIRECTS } from './src/lib/redirects';

const nextConfig: NextConfig = {
  // The repo root: apps/web imports types from ../../contracts, and a stray lockfile higher up must not be picked as root.
  outputFileTracingRoot: path.join(__dirname, '../..'),
  // Lets a verification build (NEXT_DIST_DIR=.next-build pnpm build) run beside `pnpm dev` without clobbering its .next.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  devIndicators: false,
  async redirects() {
    return REDIRECTS.map((r) => ({ ...r }));
  },
};

export default nextConfig;
