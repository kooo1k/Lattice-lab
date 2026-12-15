import { landingExample } from '@/lib/landingExample';

export function LandingExampleCard() {
  const { symbol, tracks, beats, survivesCosts, mondayGaps } = landingExample();
  const verdicts = [
    ['Tracks the Monday gap', tracks],
    ['Beats the pre-open price', beats],
    ['Survives trading costs', survivesCosts],
  ] as const;
  const lo = Math.min(...mondayGaps);
  const span = Math.max(...mondayGaps) - lo || 1;
  const points = mondayGaps.map((gap, index) => {
    const x = 2 + (index / Math.max(1, mondayGaps.length - 1)) * 356;
    const y = 44 - ((gap - lo) / span) * 40;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(' ');

  return (
    <figure className="lp-example" aria-labelledby="lp-example-title" aria-describedby="lp-attribution">
      <h2 id="lp-example-title">Weekend gap · {symbol}</h2>
      <ul className="lp-verdicts">
        {verdicts.map(([label, verdict]) => (
          <li key={label}>
            <span>{label}</span>
            <span className="lp-chip" data-verdict={verdict}>{verdict}</span>
          </li>
        ))}
      </ul>
      <svg className="lp-spark" viewBox="0 0 360 48" preserveAspectRatio="none" role="img" aria-label={`${symbol} Monday opening gaps from the recorded Weekend gap study`}>
        <polyline points={points} fill="none" vectorEffect="non-scaling-stroke" />
      </svg>
    </figure>
  );
}
