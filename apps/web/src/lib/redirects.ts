// Old paths that moved. next.config.ts serves these as permanent redirects; the query string is kept, so a shared
// link such as /app/compass?driver=us10y_real still opens the same view.
export const REDIRECTS = [
  { source: '/app', destination: '/app/weekend', permanent: false },
  { source: '/app/compass', destination: '/app/regime-map', permanent: true },
] as const;
