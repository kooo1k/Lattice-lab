// Density-aware marks (v2 design): up to 80 points, dots of radius 3.5 and bars 70% of their slot; above that,
// small translucent dots, lines for fitted values, 1px stems for bars and residuals. At most three outliers get a
// label per pane, and labels never overlap. Shared by the model panes, the diagnostic cards and the lenses.

export const DENSE_AT = 80;

export interface Marks {
  dense: boolean;
  /** Dot radius in px. */
  dotR: number;
  dotOpacity: number;
  /** Bars as a share of their slot; dense bars are drawn as 1px stems instead. */
  barFrac: number;
  /** Residuals: dots on their stems only when sparse. */
  stemDots: boolean;
}

export function marks(n: number): Marks {
  const dense = n > DENSE_AT;
  return { dense, dotR: dense ? 1.6 : 3.5, dotOpacity: dense ? 0.8 : 1, barFrac: 0.7, stemDots: !dense };
}

/** Bar width in px for a slot of `slot` px: 70% when sparse, a 1px stem when dense. */
export function barWidth(slot: number, n: number): number {
  return marks(n).dense ? 1 : Math.max(1, slot * 0.7);
}

/** Indices of the (at most) k largest outliers by |value|, largest first. */
export function largestOutliers<T>(items: readonly T[], value: (t: T) => number | null | undefined, isOutlier: (t: T) => boolean, k = 3): number[] {
  return items
    .map((t, i) => ({ i, v: value(t) }))
    .filter((x): x is { i: number; v: number } => x.v != null && Number.isFinite(x.v) && isOutlier(items[x.i]))
    .sort((a, b) => Math.abs(b.v) - Math.abs(a.v))
    .slice(0, k)
    .map((x) => x.i);
}

export interface LabelBox {
  key: string | number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Whether a box overlaps any of the others (with a 2px margin). */
export function collides(b: Omit<LabelBox, 'key'>, others: readonly Omit<LabelBox, 'key'>[], margin = 2): boolean {
  return others.some((k) => b.x < k.x + k.w + margin && k.x < b.x + b.w + margin && b.y < k.y + k.h + margin && k.y < b.y + b.h + margin);
}

/** Keeps labels in priority order, dropping any that would overlap one already kept (with a 2px margin). */
export function placeLabels<T extends LabelBox>(boxes: readonly T[], margin = 2): T[] {
  const kept: T[] = [];
  for (const b of boxes) if (!collides(b, kept, margin)) kept.push(b);
  return kept;
}

/** Rough width of a label at the 11px UI font, for overlap checks. */
export function textWidth(s: string, px = 11): number {
  return s.length * px * 0.56;
}
