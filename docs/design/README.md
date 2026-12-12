# Design

**Current design: `v4/`.** `workstation-figma.png` sets the visual language for every screen (light palette: off-white background, dark green primary, warm beige regime shading, copper for stress, muted grey secondary series; its typography, chart styling and density). The other v4 images set page structure for Backtest, Regime map, Notebook, Data sources, Hypothesis lab, On-chain and Landing, restyled in that language at the same density. Older references (`workstation-v2`, `workstation-v3`, `compass-v2`) are superseded.

## Chart rules
- Never smooth series. Equity and drawdown are stepwise per trade or week.
- One pane per unit; series with the same unit share an axis; prices of different assets rebased to 100. Never a second y-axis.
- Up to 80 points: dots and 70%-wide bars. Over 80: small dots, lines, 1px stems.
- At most 3 outlier labels per pane; labels never overlap. Scatter: label at most 6 points plus the selected one.
- Intervals are filled bands or interval bars. Legends never cover data.
- Each pane title shows its values at the crosshair; last values as tags on the right edge.
- Progressive disclosure: the answer and main chart first; diagnostics, tables and logs on demand.
- "Data by CoinGecko API" on every data screen. Charts credit TradingView Lightweight Charts in the footer.
