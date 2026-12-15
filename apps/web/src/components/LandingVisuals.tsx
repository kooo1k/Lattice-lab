import type { ReactNode } from 'react';
import type { landingExample } from '@/lib/landingExample';

type Data = Awaited<ReturnType<typeof landingExample>>;
const round = (value: number) => value.toFixed(2);

function scale(values: number[], start: number, end: number) {
  const lo = Math.min(...values);
  const span = Math.max(...values) - lo || 1;
  return (value: number) => start + ((value - lo) / span) * (end - start);
}

function Thumb({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <svg className="lp-thumb lp-artwork" viewBox="0 0 280 120" width="280" height="120"
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

export function WeekendScatter({ points }: { points: Data['points'] }) {
  const x = scale(points.map((point) => point.x), 22, 258);
  const y = scale(points.flatMap((point) => [point.y, point.fitted]), 103, 17);
  const ordered = [...points].sort((a, b) => a.x - b.x);
  const start = ordered[0];
  const end = ordered[ordered.length - 1];
  return (
    <Thumb label="Recorded NVDAx weekend moves and Monday gaps with their fitted line">
      <line className="lp-secondary-stroke lp-scatter-fit" x1={x(start.x)} y1={y(start.fitted)} x2={x(end.x)} y2={y(end.fitted)} />
      {points.map((point) => <circle className="lp-accent-fill lp-scatter-point" key={point.date} cx={x(point.x)} cy={y(point.y)} r="2" />)}
    </Thumb>
  );
}

export function WeekendLines({ points }: { points: Data['points'] }) {
  const x = scale(points.map((point) => Date.parse(point.date)), 16, 264);
  const y = scale(points.flatMap((point) => [point.x, point.y]), 99, 21);
  const line = (key: 'x' | 'y') => points.map((point) => `${round(x(Date.parse(point.date)))},${round(y(point[key]))}`).join(' ');
  return (
    <Thumb label="Recorded NVDAx weekend moves and Monday gaps across the same weekends">
      <polyline className="lp-accent-stroke" points={line('x')} />
      <polyline className="lp-secondary-stroke" points={line('y')} />
    </Thumb>
  );
}

export function MacroNodes() {
  return (
    <Thumb label="Diagram of Bitcoin linked to the three macro drivers">
      <path className="lp-quiet-stroke" d="M140 60 68 28m72 32-72 32m72-32h74" />
      <g className="lp-accent-stroke lp-accent-wash">
        <circle cx="68" cy="28" r="8" /><circle cx="68" cy="92" r="8" /><circle cx="214" cy="60" r="8" />
        <circle cx="140" cy="60" r="17" />
      </g>
      <circle className="lp-accent-fill" cx="140" cy="60" r="5" />
    </Thumb>
  );
}

export function RegimeStrip({ regimes }: { regimes: Data['regimes'] }) {
  const x = scale(regimes.flatMap(({ from, to }) => [Date.parse(from), Date.parse(to)]), 16, 264);
  return (
    <Thumb label="Recorded calm, normal and stressed Bitcoin volatility regimes">
      <g>
        {regimes.map(({ from, to, state }) => {
          const start = x(Date.parse(from));
          return <rect key={from} className={`lp-regime-${state}`} x={start} y="40" width={x(Date.parse(to)) - start} height="40" />;
        })}
        <rect className="lp-quiet-stroke" x="16" y="40" width="248" height="40" />
      </g>
    </Thumb>
  );
}

export function EquityFan({ fan }: { fan: Data['fan'] }) {
  const x = scale(fan.map((row) => Date.parse(row.date)), 16, 264);
  const y = scale(fan.flatMap((row) => [row.p05, row.p95]), 104, 16);
  const step = (key: 'p05' | 'p95' | 'median') => fan.flatMap((row, index) => {
    const next = fan[index + 1];
    return next ? [[x(Date.parse(row.date)), y(row[key])], [x(Date.parse(next.date)), y(row[key])]] : [[x(Date.parse(row.date)), y(row[key])]];
  });
  const serialize = (points: number[][]) => points.map((pair) => pair.map(round).join(',')).join(' ');
  return (
    <Thumb label="Recorded post-cost equity fan with its median and outer probability band">
      <polygon className="lp-accent-wash" points={serialize([...step('p95'), ...step('p05').reverse()])} />
      <polyline className="lp-accent-stroke" points={serialize(step('median'))} />
    </Thumb>
  );
}

export function CostBar({ costs }: { costs: Data['costs'] }) {
  const { fee, total } = costs;
  if (fee == null || total == null || fee < 0 || total <= fee) return null;
  const width = 228 * fee / total;
  return (
    <Thumb label="Recorded pool fee and price-impact bound, as shares of the combined trading cost">
      <rect className="lp-accent-fill" x="26" y="43" width={width} height="34" />
      <rect className="lp-accent-wash" x={26 + width} y="43" width={228 - width} height="34" />
      <rect className="lp-accent-stroke" x="26" y="43" width="228" height="34" />
    </Thumb>
  );
}

export function LedgerGlyph() {
  return (
    <Thumb>
      <path className="lp-quiet-stroke" d="M36 60h208" />
      <path className="lp-accent-stroke" d="M54 83c44 3 67-38 104-43 25-3 46 3 65-13" />
      <g className="lp-accent-fill">
        <circle cx="54" cy="83" r="4" /><circle cx="100" cy="70" r="4" />
        <circle cx="151" cy="42" r="4" /><circle cx="182" cy="40" r="4" /><circle cx="223" cy="27" r="4" />
      </g>
    </Thumb>
  );
}

export function LabGlyph() {
  return (
    <Thumb>
      {[20, 36, 52, 68, 84, 100].map((y, i) => (
        <g key={y} className="lp-lab-row" style={{ animationDelay: `${i * 75}ms` }}>
          <path className="lp-accent-stroke" d={`m76 ${y} 4 4 7-8`} />
          <path className="lp-quiet-stroke" d={`M102 ${y}h102`} />
        </g>
      ))}
    </Thumb>
  );
}

export function PoolGlyph() {
  return (
    <Thumb>
      <path className="lp-quiet-stroke" d="M70 60h42m-7-7 7 7-7 7m57-7h43m-7-7 7 7-7 7" />
      <g className="lp-accent-stroke">
        <path d="M32 52q16-16 32 0v16q-16 16-32 0Zm0 0q16 14 32 0m-32 8q16 14 32 0" />
        <rect x="124" y="40" width="32" height="40" rx="4" /><path d="M133 53h14m-14 8h14m-14 8h8" />
        <rect x="216" y="44" width="32" height="32" rx="4" /><path d="M217 62h30m-19 5h8" />
      </g>
    </Thumb>
  );
}
