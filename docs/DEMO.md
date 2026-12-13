# Demo (3 minutes)

1. **Landing (15 s).** The pitch: messy long-tail data in, tested answers out, without code. "Open the workstation".
2. **The question (30 s).** Weekend gap workspace: "Does weekend trading in tokenized NVIDIA predict where NVIDIA opens on Monday?" Show the cleaned, aligned weekends (cleaning log one click away) and the paired weekend-move and Monday-gap view.
3. **The honest answer (40 s).** Across 75 recorded NVDAx weekends, the in-sample beta is **1.20** (95% HAC interval **1.01 to 1.39**, placebo **p = 0.013**). The out-of-sample model has no edge over carrying forward the pre-open price (**p = 0.84**). The model's Bai–Perron diagnostic flags a break starting the week of 14 September 2026 (**p = 0.005**). Weekend-gap verdict **not significant**. The opening proxy is the 10:00 ET tokenized hourly bar, 30 minutes after the NYSE open.
4. **Backtest and ledger (35 s).** Use eight training weekends and walk forward over 67 held-out weekends, taking 58 round trips. The **conditional** verdict reflects the uncertainty and the fixed-cost assumption. Show that the result changes sign after costs.

   | Backtest measure | Recorded result |
   | --- | --- |
   | Total return at 1× costs | **−0.79%** (95% CI **−17.44% to 16.86%**) |
   | Annualized Sharpe | **−0.04** (95% CI **−1.74 to 1.51**) |
   | Deflated Sharpe probability | **48.42%** (1 variant in the demo ledger workspace) |
   | Profitable trades | **46.55%** (58 trades, 95% CI **34.33% to 59.20%**) |
   | Returns at 0×, 1×, and 2× costs | **+11.42%, −0.79%, −11.67%** |

   **Execution costs.** The simulator uses the upper end of a dated pool's 95% cost interval, or its full-range reserve scenario when the interval is unavailable. This historical run uses a **10 bp per-leg fixed scenario** because no pool calibration was available before the first held-out entry. The return and Sharpe intervals use a stationary bootstrap with a mean block length of three weeks.
5. **Breadth (30 s).** Regime map across ~17 assets with corrected significance; the hypothesis lab turning "Bitcoin falls when real yields rise" into a test battery; on-chain pools with honeypot checks.
6. **Solana and CoinGecko (20 s).** Wallet sign-in, holdings priced via CoinGecko onchain, share the result as a Blink; the API calls panel showing every CoinGecko endpoint behind the screen.
7. **Close (10 s).** Provenance on every number, intervals on every estimate, roadmap: firm-wide research ledger, evidence-gated pipeline, SDK.

Fallback: if a live API is slow, switch the API to `LATTICE_SNAPSHOT=1` (labelled with its capture time).
