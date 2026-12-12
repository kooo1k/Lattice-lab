# Lattice web

The Next.js app (see docs/briefs/agent-b-frontend.md).

## API address

The app reads the Lattice API's address from `NEXT_PUBLIC_API_URL` and nothing else. `pnpm dev` takes it from
`.env.development` (the fixture API on port 8000). Builds and deployments take it from the environment; it is
inlined at build time, so change it by rebuilding.

With no address set, the build still succeeds: the landing page shows the recorded example in `src/data` (labelled
with its date), and the app's pages say that no API address is set instead of calling anywhere.

## Vercel

- Root directory: `apps/web` (keep "Include files outside the root directory" on: the app imports types from
  `contracts/`).
- Install `pnpm install`, build `pnpm build` (the defaults).
- Environment variable: `NEXT_PUBLIC_API_URL=https://<the deployed API>`. The API must allow the site's origin
  in its `CORS_ORIGINS`, for both data requests and wallet sign-in.
- The landing page is regenerated hourly from the live API once it is reachable.

## Checks

`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`. To build beside a running `pnpm dev`:
`NEXT_DIST_DIR=.next-build pnpm build`.
