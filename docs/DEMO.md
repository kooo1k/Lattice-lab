# Demo (3 minutes)

1. **Landing (15 s).** The pitch: messy long-tail data in, tested answers out, without code. "Open the workstation".
2. **The question (30 s).** Weekend gap workspace: "Does weekend trading in tokenized NVIDIA predict where NVIDIA opens on Monday?" Show the cleaned, aligned weekends (cleaning log one click away) and the paired weekend-move and Monday-gap view.
3. **The honest answer (40 s).** Strong in-sample link (β about 1.3 with its interval), but no out-of-sample edge over the token's Monday pre-open price, and a borderline placebo. Verdict: conditional. "A naive chart would convince you; Lattice shows it is already priced in before the open."
4. **Backtest and ledger (35 s).** Backtest the weekend strategy with costs from real on-chain pool depth: the deflated Sharpe, corrected for every variant tried in the ledger, says how much is luck. Show the pipeline stages unlocking only on evidence.
5. **Breadth (30 s).** Regime map across ~17 assets with corrected significance; the hypothesis lab turning "Bitcoin falls when real yields rise" into a test battery; on-chain pools with honeypot checks.
6. **Solana and CoinGecko (20 s).** Wallet sign-in, holdings priced via CoinGecko onchain, share the result as a Blink; the API calls panel showing every CoinGecko endpoint behind the screen.
7. **Close (10 s).** Provenance on every number, intervals on every estimate, roadmap: firm-wide research ledger, evidence-gated pipeline, SDK.

Fallback: if a live API is slow, switch the API to `LATTICE_SNAPSHOT=1` (labelled with its capture time).
