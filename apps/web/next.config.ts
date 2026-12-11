import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The repo root: apps/web imports types from ../../contracts, and a stray lockfile higher up must not be picked as root.
  outputFileTracingRoot: path.join(__dirname, '../..'),
};

export default nextConfig;
