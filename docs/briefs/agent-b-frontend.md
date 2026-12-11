# Agent B: frontend (Claude Code)

**Owns:** `apps/web/` only. **Branch:** `agent/frontend`.
**Builds against:** `contracts/ts/index.ts`, `contracts/api.md`, and the API in fixture mode (`make api`). Never wait for the back end: every route answers from `contracts/fixtures/`.
**Design reference:** https://claude.ai/artifact/8yYLNEov8h2u4H532vdLf1 (the "Workstation" artboard is the main screen). Dark theme, Inter for text, JetBrains Mono for numbers. Colours: background #0B0E11, panels #10151A, borders #1E252D, text #E6E9EC, blue #4C8DFF positive, orange #F5A524 negative or warning, green #3FB68B live, purple #B48CFF the user's own portfolio.

## Tasks, in order (IDs from the backlog sheet)
1. **UI-02** App shell: header, workspace tabs, command bar slot, Hypothesis lab button, sources status, "Sample data" badge when `provenance.sample` is true.
2. **BL-01** Study registry on the client: read `GET /studies`; render any `StudyResult` by `payload.kind`.
3. **BL-04** Stacked-pane chart engine (TradingView Lightweight Charts): panes on one shared time axis, one crosshair across all panes, drag to select a range. Overlays: regime shading, break and event markers, compared series on a right axis.
4. **BL-02** Workspace document (panes, overlays, lens tab, selected range, layout) autosaved to localStorage; restored on reload.
5. **BL-05** "+ Analysis" catalogue: search, categories, each entry shows the question, method and where it lands (pane, overlay, lens, test).
6. **BL-07** Lens panel (right): tabs; Plotly for `surface3d`, `distribution`, `eigen`, `heatmap`; scatter with fit lines and intervals. Each lens recomputes on the selected range (`POST /studies/run` with the range).
7. **BL-08** Bottom tabs: Tests (rows from `test` payloads with verdict badges), Data window (values at the crosshair), Cleaning log (from `provenance[].cleaning`).
8. **BL-09** Watchlist and active-studies tree; **BL-06** command bar (add study, change instrument, run test).
9. **UI-03** "Prove" view for any result: method, formula, assumptions, stats with intervals, "Copy as Python".
10. **HL-04, HL-06** Hypothesis lab screen: claim input, parsed spec chips (editable), tests table, overall verdict, lead-lag chart, actions (Add to workspace, Share as Blink).
11. **PF-01, PF-10** Solana wallet connect and sign-in (`@solana/wallet-adapter`, Phantom and Solflare): sign a message, `POST /auth/solana`.
12. **BL-10, BL-16** Workspace switcher and the second workspace (on-chain Solana: screen table, pool-depth pane, exit-liquidity lens).
13. **UI-11** API calls panel (`GET /sources/calls`); **UI-04** Data sources screen; **TR-01, TR-02** provenance and stale flags on every number.
14. **UI-12** Landing page: pitch, product screenshot, "Launch app".
15. **UI-05** Empty, loading and error states everywhere.

## Definition of done
- `pnpm build` and `pnpm test` pass; no TypeScript errors.
- Every screen in `docs/DEMO.md` works end to end against fixture mode.
- "Data by CoinGecko API" shown wherever CoinGecko data appears.

## Do not
- Edit `contracts/` (write to `docs/contract-requests.md`).
- Compute statistics in the browser. The API returns results; the UI renders them.
