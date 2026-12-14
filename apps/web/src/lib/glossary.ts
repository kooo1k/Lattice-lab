// The glossary: one plain line on what each statistical term means and one on why it matters in Lattice. Written by
// hand; every hover explanation on every page comes from here. `match` finds the term inside labels the API writes
// (stat names, test names, method notes), so those get the same explanation as the labels written in the UI.

export interface GlossaryEntry {
  /** The term as it is usually written. */
  term: string;
  /** What it is, in one plain line. */
  what: string;
  /** Why it matters here, in one line. */
  why: string;
  /** Where the term appears inside API-written text. */
  match?: RegExp;
}

export const GLOSSARY = {
  beta: {
    term: 'β (beta)',
    what: 'How much the outcome moves, on average, for a one-unit move in the driver.',
    why: 'It is the size of the link; its 95% interval says how sure that size is.',
    match: /β|\bbeta\b/i,
  },
  se: {
    term: 'Standard error',
    what: 'How far an estimate would typically move if the sample were drawn again.',
    why: 'The 95% interval is roughly the estimate plus or minus two standard errors.',
    match: /\bstandard error\b|\bSE\b/,
  },
  p: {
    term: 'p-value',
    what: 'How often a result this strong would appear by chance if there were no real link.',
    why: 'A small p alone is not enough here: run enough tests and some will be small by luck.',
    match: /\braw p\b|\bp-value\b/i,
  },
  q: {
    term: 'q (workspace correction)',
    what: 'The p-value corrected (Benjamini–Hochberg) for every test run in the same workspace.',
    why: 'A result counts only when q is below 0.05, so testing many ideas does not manufacture findings.',
    match: /\bworkspace q\b|\bq-value\b|Benjamini[–-]Hochberg|\bFDR\b/i,
  },
  hac: {
    term: 'HAC (Newey–West) errors',
    what: 'Standard errors that allow for misses that persist over time or change in size.',
    why: 'Market data is rarely independent day to day; ordinary errors would make links look surer than they are.',
    match: /\bHAC\b|Newey[–-]West/,
  },
  placebo: {
    term: 'Placebo test',
    what: 'The same fit repeated with the timing deliberately shifted, where no real link should exist.',
    why: 'If shifted timings fit as well as the real one, the link is likely an artefact of the data.',
    match: /\bplacebo\b|\bshuffled timing\b/i,
  },
  walkForward: {
    term: 'Walk-forward / out-of-sample',
    what: 'The model is fitted on earlier data only and scored on later data it has not seen.',
    why: 'A link that only fits the data it was found in is not a link you can trade or rely on.',
    match: /\bwalk[- ]forward\b|\bout of sample\b|\bout-of-sample\b|\bheld[- ]out\b/i,
  },
  baiPerron: {
    term: 'Bai–Perron breaks',
    what: 'A search for the dates where a relationship changed, and a test of whether those changes are real.',
    why: 'A link that broke part-way through the range may not hold now.',
    match: /Bai[–-]Perron|\bbreak statistic\b|\bstructural break/i,
  },
  cusum: {
    term: 'CUSUM',
    what: 'A running sum of the model’s misses; it drifts away from zero if the relationship shifts.',
    why: 'It flags instability without needing to know the break date in advance.',
    match: /\bCUSUM\b/,
  },
  adf: {
    term: 'ADF test',
    what: 'Augmented Dickey–Fuller: tests whether a series keeps drifting (a unit root) or returns to a level.',
    why: 'Regressing one drifting series on another can show a link that is not there.',
    match: /\bADF\b|Dickey[–-]Fuller/,
  },
  kpss: {
    term: 'KPSS test',
    what: 'Tests the opposite question to ADF: whether a series is stable around a level or trend.',
    why: 'Read with ADF, it shows whether a series needs differencing before it is modelled.',
    match: /\bKPSS\b/,
  },
  bootstrap: {
    term: 'Bootstrap',
    what: 'Resampling the observed data many times to see how much an estimate varies.',
    why: 'It gives intervals without assuming the misses follow a normal curve.',
    match: /\bbootstrap/i,
  },
  sharpe: {
    term: 'Sharpe ratio',
    what: 'Average return divided by its volatility, scaled to a year.',
    why: 'It compares strategies on return per unit of risk rather than raw return.',
    match: /(?<!deflated )\bsharpe\b/i,
  },
  deflatedSharpe: {
    term: 'Deflated Sharpe',
    what: 'The probability that the Sharpe ratio is real after allowing for how many variants were tried.',
    why: 'Trying many settings and keeping the best inflates the Sharpe; this undoes that.',
    match: /\bdeflated sharpe\b/i,
  },
  drawdown: {
    term: 'Drawdown',
    what: 'The fall from the highest equity reached so far to a later low.',
    why: 'It is the loss a holder would actually have sat through.',
    match: /\bdrawdown\b/i,
  },
  monteCarlo: {
    term: 'Monte Carlo paths',
    what: 'Many alternative equity paths built by resampling the strategy’s own trades.',
    why: 'They show the range of outcomes the same edge could have produced, not just the one that happened.',
    match: /\bmonte carlo\b|\bresampled paths\b/i,
  },
  impactBound: {
    term: 'Impact bound',
    what: 'The largest price impact seen in the pool’s recorded trades of about this size.',
    why: 'It is the cost a trade of this size has actually faced, not a model of it.',
    match: /\bimpact bound\b/i,
  },
  reserveBound: {
    term: 'Reserve bound',
    what: 'The price impact implied by the pool’s reserves when no recorded trade was this large.',
    why: 'Beyond the largest recorded trade, this upper limit is the only estimate available.',
    match: /\breserve bound\b|\breserve[- ]scenario/i,
  },
  poolFee: {
    term: 'Pool fee',
    what: 'The fee the pool charges on every swap, as a share of the trade.',
    why: 'It is paid on every entry and exit, so it sets the minimum edge a strategy needs.',
    match: /\bpool fee\b/i,
  },
  filtered: {
    term: 'Filtered probability (real-time)',
    what: 'The chance of each state on a day, using only the data up to that day.',
    why: 'This is what could have been known at the time, so it is the honest reading of the current state.',
    match: /\bfiltered\b|\breal-time\b/i,
  },
  smoothed: {
    term: 'Smoothed probability',
    what: 'The chance of each state on a day, using the whole range, later days included.',
    why: 'It draws cleaner regimes in hindsight, but it could not have been known on the day.',
    match: /\bsmoothed\b|\bretrospective\b/i,
  },
  expectedDuration: {
    term: 'Expected duration',
    what: 'How long a state lasts on average once entered, from the chance of staying in it each period.',
    why: 'A state expected to last days behaves differently from one expected to last months.',
    match: /\bexpected duration\b/i,
  },
  cooks: {
    term: 'Cook’s distance',
    what: 'How much the fit would change if one observation were left out.',
    why: 'Flagged (influential) points can drive a result on their own.',
    match: /\bCook['’]s distance\b|\binfluential\b/i,
  },
  huber: {
    term: 'Robust (Huber) fit',
    what: 'A fit that gives less weight to large misses instead of squaring them.',
    why: 'If the robust β is close to the ordinary one, outliers are not driving the result.',
    match: /\bHuber\b|\brobust fit\b/i,
  },
  rerun: {
    term: 'Re-run',
    what: 'The same test run again with the same data, settings and code.',
    why: 'Re-runs count once in the correction, so repeating a test cannot lower its q.',
    match: /\bre-runs?\b/i,
  },
  reproKey: {
    term: 'Reproducibility key',
    what: 'A fingerprint of the data, settings and code version behind a result.',
    why: 'Anyone with the key can re-run the exact test and should get the same numbers.',
    match: /\breproducibility key\b/i,
  },
  var: {
    term: 'Value at Risk (VaR)',
    what: 'The one-day loss that is exceeded only on a set share of days: 1 in 20 at 95%, 1 in 100 at 99%.',
    why: 'It is a plain answer to "how bad is a bad day?", and it can be checked against the days that followed.',
    match: /\bValue at Risk\b|\bVaR\b/,
  },
  es: {
    term: 'Expected Shortfall (ES)',
    what: 'The average loss on the days worse than the Value at Risk.',
    why: 'VaR says where the tail starts; ES says how deep it goes, which is what a holder pays.',
    match: /\bexpected shortfall\b/i,
  },
  fhs: {
    term: 'Filtered historical simulation',
    what: 'Past returns rescaled by a volatility model (GARCH) to today’s level of volatility before taking the loss quantile.',
    why: 'Plain historical simulation reacts slowly when markets turn; rescaling lets the estimate rise as soon as volatility does.',
    match: /\bfiltered historical simulation\b|\bFHS\b/i,
  },
  coverage: {
    term: 'Coverage',
    what: 'Whether the days with losses over the VaR come as often as the level says, and not in clusters.',
    why: 'A VaR that is beaten too often, or several days running, understates the risk when it matters.',
    match: /\bconditional coverage\b/i,
  },
  kupiec: {
    term: 'Kupiec test',
    what: 'A test of whether the share of days over the VaR matches the share the level promises.',
    why: 'Too many days over the VaR means the estimate is too low; too few means it is too cautious.',
    match: /\bKupiec\b/,
  },
  christoffersen: {
    term: 'Christoffersen test',
    what: 'A test of whether days over the VaR are independent, or tend to follow one another.',
    why: 'Losses that bunch together are worse than the same number spread out; this catches that.',
    match: /\bChristoffersen\b|\bindependence LR\b/,
  },
  stressReplay: {
    term: 'Stress replay',
    what: 'Holding a position through the worst stretches found in the data and recording what it would have lost.',
    why: 'It shows the loss in the episodes that actually happened, which a single risk number can hide.',
    match: /\bstress repla(?:y|ys)\b/i,
  },
  granger: {
    term: 'Granger test',
    what: 'A test of whether past values of one series improve forecasts of another beyond its own past.',
    why: 'It is about forecasting, not cause: a series can help forecast another without driving it.',
    match: /\bGranger\b/,
  },
  kalman: {
    term: 'Kalman filter',
    what: 'A method that updates an estimate each day from the new data, letting the beta drift instead of fixing it.',
    why: 'It shows how the link changes day by day without choosing a window length, beside the rolling beta that does.',
    match: /\bKalman\b/,
  },
  impulseResponse: {
    term: 'Impulse response',
    what: 'How one series moves over the following days after a typical surprise move in another.',
    why: 'It turns a set of lagged coefficients into a picture of how a shock spreads and fades.',
    match: /\bimpulse responses?\b/i,
  },
  shrinkage: {
    term: 'Shrinkage (Ledoit–Wolf)',
    what: 'Pulling a covariance estimate part of the way toward a simple target, by an amount chosen from the data.',
    why: 'With many assets and few days the raw estimate is noisy; shrinking keeps the factors from chasing that noise.',
    match: /\bLedoit[–-]Wolf\b|\bshrinkage\b/i,
  },
  loading: {
    term: 'Loading',
    what: 'How strongly an asset moves with a factor; the sign says in which direction.',
    why: 'Assets with large loadings on the same factor tend to fall together, so they diversify each other less.',
    match: /\bloadings?\b/i,
  },
  parallelAnalysis: {
    term: 'Parallel analysis',
    what: 'Comparing each factor with the same factor in data shuffled so the assets no longer move together.',
    why: 'A factor that explains no more than shuffled data is noise, however large it looks.',
    match: /\bparallel analysis\b/i,
  },
  eventStudy: {
    term: 'Event study',
    what: 'Lines up the price around every release of one kind and averages the moves, measured against how the price moved in the days before.',
    why: 'One release can move a price by chance; the same move after many releases of one kind is harder to dismiss.',
    match: /\bevent study\b/i,
  },
  abnormalReturn: {
    term: 'Abnormal move',
    what: 'The move in a period after a release minus the average move over the baseline days before it.',
    why: 'It separates what the release added from the drift the price already had.',
    match: /\babnormal (?:move|return)s?\b/i,
  },
  stationary: {
    term: 'Stationary',
    what: 'A series whose average and spread stay the same over time, so it keeps returning to a level.',
    why: 'Regressions assume it; two series that each wander can look linked when they are not.',
    match: /\bstationar(?:y|ity)\b/i,
  },
  realizedVol: {
    term: 'Realized volatility',
    what: 'How much the price actually moved: the standard deviation of its daily log returns over a window.',
    why: 'It is the measured size of a typical day, the base for judging any move or risk figure.',
    match: /\brealized volatility\b/i,
  },
  garch: {
    term: 'GARCH and GJR',
    what: 'Models where today’s variance depends on yesterday’s shock and yesterday’s variance; GJR lets falls count more than rises.',
    why: 'Calm and turbulent spells cluster, so the next days’ volatility can be forecast from the recent past.',
    match: /\bGARCH\b|\bGJR\b/,
  },
  persistence: {
    term: 'Persistence',
    what: 'How much of today’s variance carries into tomorrow (α + β, plus γ/2 in GJR); near 1 means shocks fade slowly.',
    why: 'It says how long a volatile spell is expected to last.',
    match: /\bpersistence\b/i,
  },
  linkChange: {
    term: 'Link change',
    what: 'The link (β or correlation) estimated in the latest window and in the window just before it, and the difference between the two with its 95% interval and p.',
    why: 'A link that held last quarter can fade or flip; a result tested once says nothing about whether it still holds.',
  },
  linkStatus: {
    term: 'Link status',
    what: 'Unchanged when the two windows do not differ (p above 0.05); otherwise new, stronger, weaker, or held before but not now (no longer significant, or the sign flipped).',
    why: 'It names how the link moved, not only whether it moved.',
  },
  portfolioStress: {
    term: 'Wallet stress replay',
    what: 'The wallet’s current holdings, valued at today’s prices, carried through the market’s worst past spells (by the reference asset’s falls), with the loss in each and the holdings that caused most of it.',
    why: 'It shows what the same positions would have lost in a crash the data has already seen; it is a replay, not a forecast.',
  },
  pricedCoverage: {
    term: 'Priced coverage',
    what: 'The share of the wallet’s priced value that the replay could follow with a price history; holdings without one are listed as left out.',
    why: 'A replay of 60% of a wallet says nothing about the other 40%.',
  },
} satisfies Record<string, GlossaryEntry>;

export type GlossaryKey = keyof typeof GLOSSARY;

/** The glossary terms inside a piece of text, each at its first occurrence, in reading order, without overlaps. */
export function findTerms(text: string): { key: GlossaryKey; start: number; end: number }[] {
  const hits: { key: GlossaryKey; start: number; end: number }[] = [];
  for (const [key, e] of Object.entries(GLOSSARY) as [GlossaryKey, GlossaryEntry][]) {
    if (!e.match) continue;
    const m = new RegExp(e.match.source, e.match.flags.replace('g', '')).exec(text);
    if (m) hits.push({ key, start: m.index, end: m.index + m[0].length });
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: typeof hits = [];
  for (const h of hits) if (!out.length || h.start >= out[out.length - 1].end) out.push(h);
  return out;
}
