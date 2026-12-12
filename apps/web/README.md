# Lattice web

The Next.js app (see docs/briefs/agent-b-frontend.md).

## API address

The app reads the Lattice API's address from `NEXT_PUBLIC_API_URL` and nothing else. `pnpm dev` takes it from
`.env.development` (the fixture API on port 8000). Builds and deployments take it from the environment; it is
inlined at build time, so change it by rebuilding.

With no address set, the build still succeeds: the landing page shows the recorded example in `src/data` (labelled
with its date), and the app's pages say that no API address is set instead of calling anywhere.

## Deploying on Vercel: checklist

- [ ] **Framework preset:** Next.js.
- [ ] **Root directory:** `apps/web`, with "Include files outside the root directory" on (the app imports types
      from `contracts/`).
- [ ] **Install command:** `pnpm install` (the default; pnpm is detected from `pnpm-lock.yaml`).
- [ ] **Build command:** `pnpm build` (the default, `next build`).
- [ ] **Output:** `.next` (the default). Do not set `NEXT_DIST_DIR` on Vercel; it is only for local builds beside
      `pnpm dev`.
- [ ] **Node.js:** 20 or later.
- [ ] **Environment variable (required):** `NEXT_PUBLIC_API_URL=https://<the deployed API>`, for Production and
      Preview. It is inlined at build time, so redeploy after changing it. It is the only variable the app reads;
      API keys (`COINGECKO_API_KEY`, `FRED_API_KEY`, `AUTH_SECRET`) belong to the API and are never set here.
- [ ] **CORS:** the API lists the site's origin in its `CORS_ORIGINS`, for data requests and wallet sign-in.
- [ ] **After deploying:** open `/`, `/app/weekend`, `/app/regime-map` and `/lab`; the footer shows "Data by
      CoinGecko API" and the API calls count.

The build needs no running API. With `NEXT_PUBLIC_API_URL` unset, or set to an API that is down, `pnpm build`
still succeeds: the landing page uses the recorded example in `src/data` and is regenerated hourly once the API
answers; the app's pages call the API from the browser at run time.

## Checks

`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`. To build beside a running `pnpm dev`:
`NEXT_DIST_DIR=.next-build pnpm build`.

- `pnpm check:bundle [distDir]` scans a production build for API keys and secrets (QA-04). It prints only the file
  and the rule that matched.
- `pnpm e2e` runs the Playwright tests of the two demo flows (QA-02). It starts the fixture API on 8000 and
  `pnpm dev` on 3000 unless they are already running. It needs the repo's `.venv` with the API installed, and a
  browser: `pnpm exec playwright install chromium`, or set `PW_CHANNEL=chrome` to use an installed Chrome. Set
  `E2E_BASE_URL` to test a deployment instead.
