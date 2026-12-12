# Agent B: frontend (Claude Code)

**Owns:** `apps/web/` only. **Branch:** `agent/frontend`.
**Design:** `docs/design/v4/` is current; read `docs/design/README.md`. Older designs (v2, v3) are superseded.

## Done
App shell, workspaces and starters (Weekend gap, Macro liquidity, On-chain Solana); model workbench on live `model_fit` with offline fallback; linked panes with density rules and one pane per unit; diagnostics; Regime map (formerly Compass) on the single compass call; hypothesis lab on the real parser; wallet sign-in through `/auth/solana`; API calls panel from `/sources/calls`; provenance and freshness hovers; Share as Blink; on-chain pools, pool depth, exit liquidity; landing page; Vercel-ready config.

## Current tasks, in order
1. v4 restyle of every screen (see the design README), one commit per screen.
2. RL-02: ledger view and the evidence-gated pipeline (Hypothesis → Robustness → Backtest → Paper, each stage unlocked by the previous verdict; Paper shown as next).
3. BT-02: backtest view (stepwise equity and drawdown, trades, stats with intervals, deflated Sharpe, cost sensitivity, cost method per pool).
4. Reproducibility key on each result with "Re-run exactly".
5. NB-01 in-browser notebook, only if time remains.

## Definition of done
Build, typecheck, lint and tests pass; screenshots of changed pages at 1440px in `apps/web/.qa/` compared with the design; "Data by CoinGecko API" on data screens.

## Do not
Compute statistics in the browser; edit outside `apps/web/`; smooth time series.
