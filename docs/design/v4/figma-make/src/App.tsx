import { useMemo, useState } from "react";

type IconName =
  | "search"
  | "play"
  | "chevron"
  | "plus"
  | "close"
  | "code"
  | "book"
  | "chart"
  | "share"
  | "info"
  | "check"
  | "database"
  | "clock"
  | "spark";

const icons: Record<IconName, React.ReactNode> = {
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></>,
  play: <path d="m8 5 10 7-10 7Z" />,
  chevron: <path d="m8 10 4 4 4-4" />,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  close: <path d="m8 8 8 8m0-8-8 8" />,
  code: <><path d="m9 7-5 5 5 5m6-10 5 5-5 5" /><path d="m14 4-4 16" /></>,
  book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H11v17H6.5A2.5 2.5 0 0 0 4 22Z" /><path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H13v17h4.5A2.5 2.5 0 0 1 20 22Z" /></>,
  chart: <><path d="M4 19V5" /><path d="M4 19h17" /><path d="m7 15 4-5 3 3 6-7" /></>,
  share: <><circle cx="18" cy="5" r="2" /><circle cx="6" cy="12" r="2" /><circle cx="18" cy="19" r="2" /><path d="m8 11 8-5m-8 7 8 5" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><path d="M12 7h.01" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  database: <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5" /><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  spark: <><path d="M12 3v4m0 10v4M3 12h4m10 0h4" /><path d="m5.6 5.6 2.8 2.8m7.2 7.2 2.8 2.8m0-12.8-2.8 2.8m-7.2 7.2-2.8 2.8" /></>,
};

function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icons[name]}
    </svg>
  );
}

const weekendMoves = [-1.1, .7, 1.4, -.4, 1.9, -1.7, .5, 2.1, -2.4, -.8, 1.2, .8, -1.9, .3, 1.6, -.6, 1, -1.3, 2.6, -.2, .9, -2.1, 1.8, .4, -1.5, .7, 2.3, -2.7, -.5, 1.4, .2, -1.8, 1.1, 2.5, -.9, .6, -2.2, 1.7, -.3, 1.3, -.7, 2, -1.6, .4, 1.5, -2.3, .8, 1.2];
const residuals = [.14, .08, -.18, -.21, .24, .04, -.06, .31, -.28, -.09, .17, -.12, -.34, .13, -.16, .08, .22, -.14, .43, -.05, .11, -.27, .2, -.08, .05, .18, -.12, -.48, .09, .25, -.04, -.16, .12, .37, -.19, .03, -.31, .15, -.07, .21, -.11, .29, -.23, .06, .18, -.36, .1, .14];
const stressSeries = [18, 12, 9, 21, 16, 28, 19, 31, 72, 46, 22, 14, 84, 38, 17, 11, 13, 24, 37, 18, 16, 68, 43, 21, 12, 9, 27, 88, 64, 33, 15, 14, 25, 41, 29, 18, 76, 54, 26, 13, 17, 35, 62, 44, 19, 81, 39, 12];

const chartData = weekendMoves.map((weekend, index) => {
  const date = new Date(Date.UTC(2024, 5, 3 + index * 7));
  const fitted = .034 + .498 * weekend + (stressSeries[index] > 60 ? .209 * weekend : 0);
  return {
    date: date.toLocaleDateString("en-US", { month: "short", day: "2-digit", timeZone: "UTC" }),
    weekend,
    fitted,
    gap: fitted + residuals[index],
    residual: residuals[index] / .31,
    rolling: .47 + index * .0028 + Math.sin(index / 4.2) * .065,
    stress: stressSeries[index],
    outside: Math.abs(residuals[index]) > .4,
  };
});

const X0 = 38;
const X1 = 938;
const getX = (index: number) => X0 + (index / (chartData.length - 1)) * (X1 - X0);
const getY = (value: number, height: number, min: number, max: number) => 9 + ((max - value) / (max - min)) * (height - 18);
const linePath = (values: number[], height: number, min: number, max: number) =>
  values.map((value, index) => `${index ? "L" : "M"}${getX(index).toFixed(1)},${getY(value, height, min, max).toFixed(1)}`).join(" ");
const bandPath = (upper: number[], lower: number[], height: number, min: number, max: number) =>
  `${linePath(upper, height, min, max)} ${lower.map((value, reverseIndex) => {
    const index = lower.length - 1 - reverseIndex;
    return `L${getX(index).toFixed(1)},${getY(lower[index], height, min, max).toFixed(1)}`;
  }).join(" ")} Z`;

function TimeChart({
  type,
  activeIndex,
  onActive,
}: {
  type: "observed" | "fitted" | "residual" | "rolling" | "stress";
  activeIndex: number | null;
  onActive: (index: number | null) => void;
}) {
  const width = 1000;
  const height = type === "observed" ? 220 : 104;
  const configs = {
    observed: { min: -3, max: 3 },
    fitted: { min: -3, max: 3 },
    residual: { min: -2.2, max: 2.2 },
    rolling: { min: 0.25, max: 0.8 },
    stress: { min: 0, max: 100 },
  };
  const { min, max } = configs[type];
  const tickValues = [max, max - (max - min) / 3, max - (2 * (max - min)) / 3, min];
  const x = activeIndex === null ? null : getX(activeIndex);
  const y = (v: number) => getY(v, height, min, max);
  const fitted = linePath(chartData.map((d) => d.fitted), height, min, max);
  const rolling = linePath(chartData.map((d) => d.rolling), height, min, max);
  const stress = linePath(chartData.map((d) => d.stress), height, min, max);
  const last = chartData[chartData.length - 1];
  const lastValue = type === "fitted" ? last.fitted : type === "residual" ? last.residual : type === "rolling" ? last.rolling : type === "stress" ? last.stress : last.gap;
  const tagText = type === "stress" ? `${lastValue.toFixed(0)}%` : type === "rolling" ? `β ${lastValue.toFixed(2)}` : `${lastValue >= 0 ? "+" : ""}${lastValue.toFixed(2)}${type === "residual" ? "σ" : "%"}`;

  return (
    <div className="relative h-full w-full" onMouseLeave={() => onActive(null)}>
      <svg className="h-full w-full overflow-visible" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={`${type} time series`}>
        {[0, 1, 2, 3].map((i) => <g key={i}><line x1={X0} x2={X1} y1={9 + i * ((height - 18) / 3)} y2={9 + i * ((height - 18) / 3)} stroke="#e7eae6" strokeWidth="1" vectorEffect="non-scaling-stroke" /><text x="30" y={12 + i * ((height - 18) / 3)} textAnchor="end" fontFamily="DM Mono" fontSize="9.5" fill="#858e88">{type === "stress" ? `${tickValues[i].toFixed(0)}%` : tickValues[i].toFixed(1)}</text></g>)}
        {chartData.map((d, i) => d.stress > 60 && <rect key={`stress-${i}`} x={getX(i) - 9.5} y="9" width="19" height={height - 18} fill="#b77a3d" opacity=".055" />)}
        {(type === "observed" || type === "residual") && <line x1={X0} x2={X1} y1={y(0)} y2={y(0)} stroke="#afb7b1" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
        {type === "observed" && <>
          {chartData.map((d, i) => {
            const pointX = getX(i);
            const zeroY = y(0);
            const barY = y(d.weekend);
            const gapY = y(d.gap);
            return <g key={d.date}>
              <rect x={pointX - 5.5} y={Math.min(zeroY, barY)} width="7" height={Math.max(1, Math.abs(zeroY - barY))} rx="1.5" fill={d.weekend >= 0 ? "#3c7762" : "#789089"} />
              <line x1={pointX - 1.5} y1={barY} x2={pointX + 4.5} y2={gapY} stroke="#84918b" strokeWidth="1" vectorEffect="non-scaling-stroke" />
              <circle cx={pointX + 4.5} cy={gapY} r={d.outside ? "3.8" : "2.7"} fill={d.outside ? "#fff" : "#243e35"} stroke={d.outside ? "#a36630" : "#243e35"} strokeWidth={d.outside ? "1.5" : "1"} vectorEffect="non-scaling-stroke" />
            </g>;
          })}
        </>}
        {type === "fitted" && <>
          <path d={bandPath(chartData.map((d) => d.fitted + .62), chartData.map((d) => d.fitted - .62), height, min, max)} fill="#dceae5" opacity=".9" />
          <path d={fitted} fill="none" stroke="#245c4b" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          {chartData.map((d, i) => <circle key={i} cx={getX(i)} cy={y(d.gap)} r="2" fill="#fff" stroke="#6f7f78" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
        </>}
        {type === "residual" && <>
          {[2, -2].map((v) => <line key={v} x1={X0} x2={X1} y1={y(v)} y2={y(v)} stroke="#b8c0bb" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />)}
          {chartData.map((d, i) => <g key={i}><line x1={getX(i)} x2={getX(i)} y1={y(0)} y2={y(d.residual)} stroke={Math.abs(d.residual) > 1.3 ? "#a36630" : "#667a71"} strokeWidth="1.2" vectorEffect="non-scaling-stroke" /><circle cx={getX(i)} cy={y(d.residual)} r="1.8" fill={Math.abs(d.residual) > 1.3 ? "#a36630" : "#53685f"} /></g>)}
          {chartData.map((d, i) => Math.abs(d.residual) > 1.3 && <text key={`label-${i}`} x={getX(i)} y={y(d.residual) + (d.residual > 0 ? -5 : 10)} textAnchor="middle" fontSize="9" fill="#8a5b31">{d.residual > 0 ? "+" : ""}{d.residual.toFixed(1)}σ</text>)}
        </>}
        {type === "rolling" && <>
          <path d={bandPath(chartData.map((d) => d.rolling + .105), chartData.map((d) => d.rolling - .105), height, min, max)} fill="#dceae5" opacity=".9" />
          <path d={rolling} fill="none" stroke="#245c4b" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          <line x1={X0} x2={X1} y1={y(.498)} y2={y(.498)} stroke="#7f8984" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          <rect x={X0} y="9" width={getX(11) - X0} height={height - 18} fill="#f1f2f0" opacity=".78" />
          <text x={(X0 + getX(11)) / 2} y="20" textAnchor="middle" fontSize="9" fill="#8a918d">warm-up</text>
        </>}
        {type === "stress" && <>
          <path d={`${stress} L${X1},${height - 9} L${X0},${height - 9} Z`} fill="#eee4d7" opacity=".85" />
          <path d={stress} fill="none" stroke="#a6672c" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
          <line x1={X0} x2={X1} y1={y(50)} y2={y(50)} stroke="#c7a987" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
        </>}
        {type !== "observed" && <g><rect x="946" y={Math.max(8, Math.min(height - 27, y(lastValue) - 9))} width="51" height="18" rx="4" fill={type === "stress" ? "#f3e8da" : "#edf4f1"} /><text x="971.5" y={Math.max(21, Math.min(height - 14, y(lastValue) + 3))} textAnchor="middle" fontFamily="DM Mono" fontSize="9" fill={type === "stress" ? "#8b5829" : "#315c4d"}>{tagText}</text></g>}
        {x !== null && <line x1={x} x2={x} y1="5" y2={height - 5} stroke="#31443c" strokeWidth="1" opacity=".8" vectorEffect="non-scaling-stroke" />}
        <rect x={X0 - 10} y="0" width={X1 - X0 + 20} height={height} fill="transparent" onMouseMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          const point = Math.round(((event.clientX - bounds.left) / bounds.width) * (chartData.length - 1));
          onActive(Math.max(0, Math.min(chartData.length - 1, point)));
        }} />
      </svg>
      {activeIndex !== null && type === "observed" && (
        <div className="pointer-events-none absolute top-2 z-20 min-w-40 rounded-md border border-[#d9ddd7] bg-white px-3 py-2 text-[11px] shadow-[0_6px_18px_rgba(26,36,31,.08)]" style={{ left: `${Math.min(73, Math.max(5, (activeIndex / 47) * 88))}%` }}>
          <div className="mb-1.5 font-medium text-[#24302b]">{chartData[activeIndex].date}, {activeIndex < 31 ? "2024" : "2025"}</div>
          <div className="flex justify-between gap-5"><span className="text-[#6c756f]">Weekend move</span><b className="font-mono font-medium">{chartData[activeIndex].weekend.toFixed(2)}%</b></div>
          <div className="flex justify-between gap-5"><span className="text-[#6c756f]">Monday gap</span><b className="font-mono font-medium">{chartData[activeIndex].gap.toFixed(2)}%</b></div>
          <div className="mt-1 border-t border-[#edf0ec] pt-1 text-[#547066]">Source details available</div>
        </div>
      )}
    </div>
  );
}

function Pill({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "green" | "amber" }) {
  const colors = tone === "green" ? "border-[#bdd8cd] bg-[#edf6f2] text-[#1f624d]" : tone === "amber" ? "border-[#e2cfb5] bg-[#faf5ed] text-[#87551f]" : "border-[#dfe3de] bg-[#f8faf8] text-[#4e5b55]";
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${colors}`}>{children}</span>;
}

function ScatterChart() {
  const w = 300;
  const h = 220;
  const pad = 34;
  const pos = (v: number) => pad + ((v + 3) / 6) * (w - pad * 2);
  const py = (v: number) => h - pad - ((v + 3) / 6) * (h - pad * 2);
  return <svg className="h-[220px] w-full" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Weekend move against Monday gap scatter plot">
    {[0, 1, 2, 3, 4].map((i) => <g key={i}><line x1={pad} x2={w - pad} y1={pad + i * ((h - pad * 2) / 4)} y2={pad + i * ((h - pad * 2) / 4)} stroke="#e8ebe7" /><line y1={pad} y2={h - pad} x1={pad + i * ((w - pad * 2) / 4)} x2={pad + i * ((w - pad * 2) / 4)} stroke="#e8ebe7" /></g>)}
    <path d={`M${pos(-3)},${py(-3 * .498 - .43)} L${pos(3)},${py(3 * .498 - .43)} L${pos(3)},${py(3 * .498 + .43)} L${pos(-3)},${py(-3 * .498 + .43)} Z`} fill="#dceae5" opacity=".8" />
    <line x1={pos(-3)} y1={py(-3)} x2={pos(3)} y2={py(3)} stroke="#9da6a1" strokeDasharray="4 4" />
    <text x={pos(.92)} y={py(2.18)} transform={`rotate(-34 ${pos(.92)} ${py(2.18)})`} fontSize="8.5" fill="#7b847f">full pass-through</text>
    <line x1={pos(-3)} y1={py(.034 - 3 * .498)} x2={pos(3)} y2={py(.034 + 3 * .498)} stroke="#245c4b" strokeWidth="1.8" />
    {chartData.map((d, i) => <circle key={i} cx={pos(d.weekend)} cy={py(d.gap)} r={d.outside ? "3" : "2.2"} fill={d.outside ? "#fff" : "#496d60"} stroke={d.outside ? "#a36630" : "#496d60"} />)}
    <line x1={pad} x2={w - pad} y1={py(0)} y2={py(0)} stroke="#b6bdb8" /><line y1={pad} y2={h - pad} x1={pos(0)} x2={pos(0)} stroke="#b6bdb8" />
    <text x={w / 2} y={h - 5} textAnchor="middle" fontSize="9.5" fill="#69736d">Weekend move (%)</text>
    <text x="9" y={h / 2} textAnchor="middle" transform={`rotate(-90 9 ${h / 2})`} fontSize="9.5" fill="#69736d">Monday gap (%)</text>
    {[-3, 0, 3].map((v) => <g key={v}><text x={pos(v)} y={h - 19} textAnchor="middle" fontSize="8.5" fill="#8a928d">{v}</text><text x="27" y={py(v) + 3} textAnchor="end" fontSize="8.5" fill="#8a928d">{v}</text></g>)}
  </svg>;
}

function ChartSection({ title, note, type, activeIndex, onActive }: { title: string; note: string; type: "fitted" | "residual" | "rolling" | "stress"; activeIndex: number | null; onActive: (n: number | null) => void }) {
  const point = chartData[activeIndex ?? chartData.length - 1];
  const value = type === "fitted"
    ? `Fitted ${point.fitted >= 0 ? "+" : ""}${point.fitted.toFixed(2)}%`
    : type === "residual"
      ? `Residual ${point.residual >= 0 ? "+" : ""}${point.residual.toFixed(2)}σ`
      : type === "rolling"
        ? `Rolling β ${point.rolling.toFixed(2)} [${(point.rolling - .11).toFixed(2)}, ${(point.rolling + .11).toFixed(2)}]`
        : `Stress probability ${(point.stress / 100).toFixed(2)}`;
  return (
    <div className="grid grid-cols-[190px_1fr] border-t border-[#e4e7e2] py-3">
      <div className="pr-5 pt-1">
        <h3 className="text-[11px] font-semibold text-[#26322d]">{title}</h3>
        <div className="mt-1.5 font-mono text-[10px] font-medium leading-4 text-[#315c4d]">{value}</div>
        <p className="mt-1 text-[10px] leading-4 text-[#7a827d]">{note}</p>
      </div>
      <div className="h-[104px]"><TimeChart type={type} activeIndex={activeIndex} onActive={onActive} /></div>
    </div>
  );
}

const coeffs = [
  ["Weekend move", "0.498", "0.064", "7.72", "<0.001", "0.37 — 0.63"],
  ["Stress × weekend", "0.209", "0.092", "2.20", "0.028", "0.02 — 0.40"],
  ["Constant", "0.034", "0.132", "0.25", "0.800", "-0.23 — 0.30"],
];

export default function App() {
  const [activeIndex, setActiveIndex] = useState<number | null>(39);
  const [regime, setRegime] = useState("All");
  const [detailTab, setDetailTab] = useState("Coefficients");
  const [variable, setVariable] = useState(true);
  const [ranAt, setRanAt] = useState("09:42:18");
  const [running, setRunning] = useState(false);
  const [workspace, setWorkspace] = useState("Weekend gap");
  const dateLabels = useMemo(() => ["Jun 03 ’24", "Aug 05", "Oct 07", "Dec 09", "Feb 10 ’25", "Apr 28"], []);

  const runModel = () => {
    setRunning(true);
    window.setTimeout(() => {
      setRunning(false);
      setRanAt(new Date().toLocaleTimeString([], { hour12: false }));
    }, 650);
  };

  return (
    <div className="min-h-screen bg-[#f6f7f4] text-[#202a26]">
      <header className="sticky top-0 z-40 border-b border-[#dfe2dd] bg-[#fbfcfa]/95 backdrop-blur">
        <div className="flex h-14 items-center px-5">
          <div className="mr-8 flex items-center gap-2.5">
            <div className="grid h-7 w-7 place-items-center rounded bg-[#203d33] text-[11px] font-semibold tracking-tight text-white">L</div>
            <span className="text-[15px] font-semibold tracking-[-.02em]">Lattice</span>
          </div>
          <nav className="flex h-full items-center gap-0.5 text-xs" aria-label="Primary navigation">
            {["Workstation", "Backtest", "Notebook", "Lab", "Regime map", "On-chain", "Sources"].map((item) => (
              <button key={item} className={`h-full border-b-2 px-3.5 transition-colors ${item === "Workstation" ? "border-[#285d4c] font-semibold text-[#234c3f]" : "border-transparent text-[#69726d] hover:text-[#26332e]"}`}>{item}</button>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2.5">
            <button className="flex h-8 w-56 items-center gap-2 rounded-md border border-[#d9ddd7] bg-white px-2.5 text-[11px] text-[#76807a] shadow-[0_1px_1px_rgba(0,0,0,.02)]">
              <Icon name="search" size={14} /><span>Search series or commands</span><kbd className="ml-auto rounded border border-[#dfe2de] bg-[#f5f6f4] px-1.5 py-0.5 font-sans text-[9px] text-[#707a74]">⌘ K</kbd>
            </button>
            <button className="rounded-md border border-[#d5dad5] bg-white px-3 py-2 text-[11px] font-medium text-[#37423d]">Connect wallet</button>
          </div>
        </div>
        <div className="flex h-10 items-end gap-1 px-5">
          {["Weekend gap", "Macro liquidity", "On-chain Solana"].map((item) => (
            <button key={item} onClick={() => setWorkspace(item)} className={`group flex h-9 items-center gap-2 rounded-t-md border border-b-0 px-3 text-[11px] ${workspace === item ? "border-[#d9ddd7] bg-[#f6f7f4] font-medium text-[#2c3833]" : "border-transparent text-[#7a837e] hover:bg-[#f5f6f4]"}`}>
              {item}<span className="opacity-0 group-hover:opacity-100"><Icon name="close" size={11} /></span>
            </button>
          ))}
          <button className="mb-1 ml-1 grid h-7 w-7 place-items-center rounded text-[#77817b] hover:bg-[#eef0ed]" aria-label="Add workspace"><Icon name="plus" size={14} /></button>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-6 pb-14 pt-6">
        <div className="mb-5 flex items-start justify-between">
          <div>
            <div className="mb-1.5 flex items-center gap-2 text-[10px] font-medium uppercase tracking-[.09em] text-[#738078]">
              Study 04 <span className="h-1 w-1 rounded-full bg-[#aeb5b0]" /> Updated {ranAt}
            </div>
            <h1 className="max-w-4xl text-[25px] font-medium tracking-[-.035em] text-[#1f2a26]">Does weekend trading in tokenized NVIDIA predict where NVIDIA opens on Monday?</h1>
          </div>
          <div className="flex items-center gap-2">
            <button className="action-button"><Icon name="code" /> Copy as Python</button>
            <button className="action-button"><Icon name="book" /> Open notebook</button>
            <button className="action-button"><Icon name="chart" /> Backtest</button>
            <button className="action-button"><Icon name="share" /> Share</button>
          </div>
        </div>

        <section className="mb-5 grid grid-cols-[minmax(0,1fr)_390px] gap-5">
          <div className="rounded-lg border border-[#dfe3dd] bg-white p-5 shadow-[0_1px_2px_rgba(29,40,35,.03)]">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-[.1em] text-[#7b847f]">Model specification</div>
                <div className="font-mono text-[16px] text-[#26332e]">
                  Monday gap<sub className="text-[10px] text-[#7b847f]">t</sub> <span className="mx-2 text-[#8b948f]">~</span>
                  {variable && <span className="rounded border border-[#cbded6] bg-[#f0f7f4] px-2 py-1 text-[#1d5b47]">weekend move<sub className="text-[9px]">t</sub></span>}
                  {variable && <button onClick={() => setVariable(false)} className="ml-1 text-[#81908a]" aria-label="Remove variable"><Icon name="close" size={12} /></button>}
                  {!variable && <button onClick={() => setVariable(true)} className="inline-flex items-center gap-1 rounded border border-dashed border-[#bbc4be] px-2 py-1 text-[11px] text-[#65716b]"><Icon name="plus" size={12} /> Add variable</button>}
                </div>
              </div>
              <button onClick={runModel} disabled={running} className="flex h-9 min-w-24 items-center justify-center gap-2 rounded-md bg-[#244f41] px-4 text-xs font-semibold text-white shadow-[0_1px_2px_rgba(20,52,41,.15)] transition hover:bg-[#1c4337] disabled:opacity-70">
                <Icon name="play" size={13} /> {running ? "Running…" : "Run model"}
              </button>
            </div>
            <div className="grid grid-cols-[1.6fr_.55fr_1fr] gap-3 border-t border-[#eaede9] pt-4">
              <label className="control-label">Estimator
                <button className="control-select"><span>Least squares · Newey–West</span><Icon name="chevron" size={13} /></button>
              </label>
              <label className="control-label">Lags
                <button className="control-select"><span>2</span><Icon name="chevron" size={13} /></button>
              </label>
              <div className="control-label">Market regime
                <div className="mt-1.5 flex rounded-md border border-[#dce0db] bg-[#f6f7f5] p-0.5">
                  {["All", "Calm", "Stressed"].map((item) => <button key={item} onClick={() => setRegime(item)} className={`flex-1 rounded px-2 py-1.5 text-[10px] ${regime === item ? "bg-white font-semibold text-[#2e4039] shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-[#747e78]"}`}>{item}</button>)}
                </div>
              </div>
            </div>
          </div>

          <aside className="rounded-lg border border-[#bad1c8] bg-[#f3f8f6] p-5 shadow-[0_1px_2px_rgba(29,40,35,.03)]">
            <div className="flex items-start justify-between">
              <div>
                <div className="mb-2 text-[10px] font-semibold uppercase tracking-[.1em] text-[#587166]">Headline answer</div>
                <Pill tone="green"><span className="h-1.5 w-1.5 rounded-full bg-[#2c755a]" /> Significant</Pill>
              </div>
              <button className="text-[#6d8078]" title="View source and method"><Icon name="info" size={15} /></button>
            </div>
            <div className="mt-4 flex items-end gap-2">
              <span className="font-mono text-[30px] font-medium tracking-[-.04em] text-[#184c3b]">0.498</span>
              <span className="mb-1.5 text-xs text-[#688078]">pass-through</span>
            </div>
            <div className="mt-1 font-mono text-[11px] text-[#526a61]">95% CI&nbsp; 0.37 — 0.63 &nbsp;·&nbsp; p &lt; 0.001</div>
            <p className="mt-4 border-t border-[#dbe8e3] pt-3 text-[12px] leading-[1.6] text-[#3e514a]">Calm weeks pass through <b className="font-semibold text-[#23473b]">0.50</b> of the weekend move to Monday's open; stressed weeks pass through <b className="font-semibold text-[#23473b]">0.71</b>.</p>
          </aside>
        </section>

        <section className="rounded-lg border border-[#dfe3dd] bg-white shadow-[0_1px_2px_rgba(29,40,35,.03)]">
          <div className="flex items-center justify-between border-b border-[#e5e8e4] px-5 py-4">
            <div>
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-semibold tracking-[-.01em]">Observed relationship</h2>
                <Pill tone="green"><span className="h-1.5 w-1.5 rounded-full bg-[#2c755a]" /> Significant</Pill>
              </div>
              <p className="mt-1.5 font-mono text-[12px] font-medium text-[#36554a]">Pass-through β 0.50 <span className="text-[#6d7b75]">[0.37, 0.63]</span> <span className="mx-1.5 text-[#a1a9a4]">·</span> R² 0.71 <span className="mx-1.5 text-[#a1a9a4]">·</span> 48 weekends</p>
            </div>
            <div className="flex items-center gap-5 text-[10px] text-[#69736d]">
              <span className="flex items-center gap-1.5"><i className="h-3 w-1.5 rounded-sm bg-[#3c7762]" /> Weekend move</span>
              <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full bg-[#243e35]" /> Monday gap</span>
              <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full border border-[#a36630] bg-white" /> Outside 95% PI</span>
            </div>
          </div>
          <div className="px-5">
            <div className="grid grid-cols-[190px_minmax(0,3fr)_minmax(245px,1fr)] gap-4 py-4">
              <div className="pt-1">
                <h3 className="text-[11px] font-semibold text-[#26322d]">Weekend to Monday</h3>
                <div className="mt-1.5 font-mono text-[10px] font-medium leading-4 text-[#315c4d]">
                  {activeIndex !== null ? `${chartData[activeIndex].date} · ${chartData[activeIndex].weekend >= 0 ? "+" : ""}${chartData[activeIndex].weekend.toFixed(2)}% → ${chartData[activeIndex].gap >= 0 ? "+" : ""}${chartData[activeIndex].gap.toFixed(2)}%` : "Hover to inspect a weekend"}
                </div>
                <p className="mt-1 text-[10px] leading-4 text-[#7a827d]">Token return bar, Monday gap dot · shared % axis</p>
                <div className="mt-5 border-l-2 border-[#d9e6e1] pl-2.5 text-[10px] leading-4 text-[#67736d]">Shorter connectors indicate more of the weekend move carried through.</div>
              </div>
              <div className="h-[220px] min-w-0"><TimeChart type="observed" activeIndex={activeIndex} onActive={setActiveIndex} /></div>
              <div className="border-l border-[#e6e9e5] pl-4">
                <h3 className="text-[11px] font-semibold text-[#26322d]">Pass-through fit</h3>
                <p className="mt-0.5 text-[9px] text-[#7a827d]">β 0.50 · 95% confidence band</p>
                <ScatterChart />
              </div>
            </div>
            <ChartSection title="Model fit" note="Actual gap vs fitted · 95% prediction interval" type="fitted" activeIndex={activeIndex} onActive={setActiveIndex} />
            <ChartSection title="Residuals" note="Standardised errors · stems from zero · ±2σ" type="residual" activeIndex={activeIndex} onActive={setActiveIndex} />
            <ChartSection title="Rolling strength" note="16-week β · band · full-sample reference" type="rolling" activeIndex={activeIndex} onActive={setActiveIndex} />
            <ChartSection title="Stress probability" note="Hidden Markov regime · stressed above 0.50" type="stress" activeIndex={activeIndex} onActive={setActiveIndex} />
            <div className="ml-[190px] flex justify-between border-t border-[#eef0ed] px-[4%] pb-4 pt-2 font-mono text-[10px] text-[#7f8883]">{dateLabels.map((d) => <span key={d}>{d}</span>)}</div>
          </div>
        </section>

        <section className="mt-5 overflow-hidden rounded-lg border border-[#dfe3dd] bg-white shadow-[0_1px_2px_rgba(29,40,35,.03)]">
          <div className="flex items-center border-b border-[#e2e6e1] px-4">
            {["Coefficients", "Fit & diagnostics", "Robustness", "Model comparison", "Data", "Cleaning log", "API calls"].map((tab) => (
              <button key={tab} onClick={() => setDetailTab(tab)} className={`border-b-2 px-3 py-3.5 text-[11px] ${detailTab === tab ? "border-[#285d4c] font-semibold text-[#234c3f]" : "border-transparent text-[#707a74]"}`}>{tab}</button>
            ))}
            <button className="ml-auto flex items-center gap-1.5 text-[10px] text-[#66736c]">Collapse details <Icon name="chevron" size={12} /></button>
          </div>
          {detailTab === "Coefficients" ? (
            <div className="grid grid-cols-[1fr_300px]">
              <div className="p-5">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead><tr className="border-b border-[#e3e6e2] text-[9px] uppercase tracking-[.06em] text-[#7e8782]">
                    {["Variable", "Estimate", "Std. error", "t", "p-value", "95% interval"].map((h) => <th key={h} className="pb-2.5 font-medium">{h}</th>)}
                  </tr></thead>
                  <tbody>{coeffs.map((row, i) => <tr key={row[0]} className="border-b border-[#eef0ed] last:border-0">
                    {row.map((value, j) => <td key={j} className={`py-3 ${j > 0 ? "font-mono" : "font-medium"} ${i < 2 && j === 1 ? "text-[#1f654e]" : "text-[#47534d]"}`}>{value}{j === 0 && i < 2 && <span className="ml-2 inline-block h-1.5 w-1.5 rounded-full bg-[#438268]" />}</td>)}
                  </tr>)}</tbody>
                </table>
              </div>
              <div className="border-l border-[#e5e8e4] bg-[#fafbf9] p-5">
                <div className="text-[10px] font-semibold uppercase tracking-[.08em] text-[#747e78]">Fit summary</div>
                <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3">
                  {[["n", "48"], ["R²", "0.706"], ["Adjusted R²", "0.693"], ["AIC", "136.1"], ["BIC", "141.7"], ["DW", "2.06"]].map(([k, v]) => <div key={k} className="flex items-end justify-between border-b border-[#e8ebe7] pb-1.5"><span className="text-[10px] text-[#79817d]">{k}</span><b className="font-mono text-[11px] font-medium">{v}</b></div>)}
                </div>
              </div>
            </div>
          ) : (
            <div className="p-6">
              <div className="grid grid-cols-4 gap-3">
                {["No autocorrelation", "Normal residuals", "Stable variance", "No structural break"].map((check) => <div key={check} className="rounded-md border border-[#dfe5e0] bg-[#fafcfb] p-3"><Pill tone="green"><Icon name="check" size={11} /> Pass</Pill><div className="mt-2 text-xs font-medium">{check}</div><div className="mt-1 font-mono text-[10px] text-[#77817b]">p = {check === "No autocorrelation" ? "0.93" : check === "Normal residuals" ? "0.58" : check === "Stable variance" ? "0.70" : "0.41"}</div></div>)}
              </div>
              <p className="mt-4 text-[11px] text-[#707a74]">Select a diagnostic to reveal its chart, assumptions, and test details.</p>
            </div>
          )}
        </section>

        <footer className="mt-4 flex items-center justify-between px-1 text-[10px] text-[#758079]">
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5 font-medium text-[#53615a]"><Icon name="database" size={13} /> Data by CoinGecko API</span>
            <span>Market prices: CoinGecko · Macro series: FRED</span>
            <button className="underline decoration-[#b5bcb7] underline-offset-2">View provenance</button>
          </div>
          <div className="flex items-center gap-1.5"><Icon name="clock" size={12} /> Cleaned and aligned 2 min ago · 3 rules applied</div>
        </footer>
      </main>
    </div>
  );
}
