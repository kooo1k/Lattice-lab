// v4 chart palette (docs/design/v4/workstation-figma.png and figma-make/src/App.tsx), in one place for every chart.
// Light ground, dark green primary, copper for stress and outliers, warm beige regime shading, muted grey secondary.

/** Categorical slots in fixed order, never cycled. Validated on #ffffff with the dataviz palette checks (lightness,
 * chroma, CVD and normal-vision separation, contrast all pass; worst adjacent CVD ΔE 7.5, so series also carry their
 * names in pane titles and legends). */
export const CATEGORICAL = ['#16805e', '#c4661a', '#3266d6', '#b0408a'] as const;

export const V4 = {
  surface: '#ffffff',
  ground: '#f6f7f4',
  grid: '#e7eae6',
  axis: '#afb7b1',
  tick: '#737d77',
  text: '#4e5b55',
  strong: '#202a26',
  rule: '#d5dad5',
  primary: '#285d4c',
  /** Fitted lines and rolling estimates. */
  fit: '#245c4b',
  /** Intervals as filled bands. */
  band: '#dceae5',
  /** Weekend move bars: up and down. */
  barPos: '#3c7762',
  barNeg: '#789089',
  /** Outcome dots (Monday gap) and the dependent series. */
  outcome: '#243e35',
  observedStroke: '#6f7f78',
  connector: '#84918b',
  residual: '#667a71',
  copper: '#a36630',
  stressLine: '#a6672c',
  stressFill: '#eee4d7',
  /** Regime shading behind every pane. */
  stressShade: 'rgba(183, 122, 61, 0.09)',
  calmShade: 'rgba(44, 117, 90, 0.05)',
  grey: '#8a948f',
  crosshair: '#31443c',
} as const;
