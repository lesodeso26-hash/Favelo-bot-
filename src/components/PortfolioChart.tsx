import { useState } from "react";
import { TrendingUp } from "lucide-react";
import { DEMO_PORTFOLIO_SERIES } from "../modules/dashboard";
import type { Timeframe } from "../types/domain";

const TIMEFRAMES: Timeframe[] = ["1H", "1D", "1W", "1M", "ALL"];

export function PortfolioChart() {
  const [timeframe, setTimeframe] = useState<Timeframe>("1W");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const series = DEMO_PORTFOLIO_SERIES[timeframe];
  const points = series.points;

  const width = 620;
  const height = 225;
  const padLeft = 56;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  const allValues = points.flatMap((p) => [p.portfolioEur, p.solBenchmarkEur]);
  const maxVal = Math.max(...allValues) * 1.1;
  const minVal = 0;

  const xFor = (i: number) =>
    padLeft + (points.length > 1 ? (i / (points.length - 1)) * innerW : innerW / 2);
  const yFor = (val: number) => padTop + innerH - ((val - minVal) / (maxVal - minVal || 1)) * innerH;

  const portfolioLine = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${xFor(i).toFixed(1)} ${yFor(p.portfolioEur).toFixed(1)}`)
    .join(" ");

  const portfolioArea = `${portfolioLine} L ${xFor(points.length - 1).toFixed(1)} ${(padTop + innerH).toFixed(1)} L ${xFor(0).toFixed(1)} ${(padTop + innerH).toFixed(1)} Z`;

  const solLine = points
    .map(
      (p, i) =>
        `${i === 0 ? "M" : "L"} ${xFor(i).toFixed(1)} ${yFor(p.solBenchmarkEur).toFixed(1)}`,
    )
    .join(" ");

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => Math.round(maxVal * ratio));
  const activePoint = hoverIdx !== null ? points[hoverIdx] : points[points.length - 1];

  return (
    <div className="favelo-card rounded-2xl p-4">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-white">Portfolio Performance</h2>
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
            DEMO CHART
          </span>
        </div>

        {/* Timeframe pills */}
        <div className="flex items-center gap-1 rounded-lg border border-cyan-400/15 bg-slate-900/70 p-0.5">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => {
                setTimeframe(tf);
                setHoverIdx(null);
              }}
              className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                timeframe === tf
                  ? "bg-cyan-500/25 text-cyan-200 shadow-xs"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {tf}
            </button>
          ))}
        </div>
      </div>

      {/* Legend */}
      <div className="mt-2.5 flex flex-wrap items-center gap-5 text-xs">
        <div className="flex items-center gap-2 text-slate-300">
          <span className="h-0.5 w-4 rounded bg-emerald-400" />
          <span>
            Portfolio (Paper Demo:{" "}
            <strong className="text-white tabular-nums">
              {activePoint.portfolioEur.toLocaleString("de-DE")} €
            </strong>
            )
          </span>
        </div>
        <div className="flex items-center gap-2 text-slate-300">
          <span className="h-0.5 w-4 rounded bg-indigo-400" />
          <span>
            SOL Benchmark (Demo:{" "}
            <strong className="text-slate-200 tabular-nums">
              {activePoint.solBenchmarkEur.toLocaleString("de-DE")} €
            </strong>
            )
          </span>
        </div>
      </div>

      {/* Chart + Right Summary Column */}
      <div className="mt-3 grid grid-cols-1 gap-4 xl:grid-cols-[1fr_140px]">
        <div className="relative overflow-hidden">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="h-56 w-full select-none"
            role="img"
            aria-label="Paper portfolio performance demo chart"
          >
            <defs>
              <linearGradient id="portfolioFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#14b8a6" stopOpacity="0.32" />
                <stop offset="100%" stopColor="#14b8a6" stopOpacity="0.01" />
              </linearGradient>
              <linearGradient id="portfolioStroke" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#22d3ee" />
                <stop offset="100%" stopColor="#34d399" />
              </linearGradient>
            </defs>

            {/* Horizontal grid lines */}
            {yTicks.map((tick) => {
              const y = yFor(tick);
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="rgba(148, 163, 184, 0.14)"
                    strokeDasharray="3 4"
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 4}
                    textAnchor="end"
                    fill="#94a3b8"
                    fontSize="10"
                    className="tabular-nums"
                  >
                    {tick.toLocaleString("de-DE")} €
                  </text>
                </g>
              );
            })}

            {/* Area & lines */}
            <path d={portfolioArea} fill="url(#portfolioFill)" />
            <path
              d={solLine}
              fill="none"
              stroke="#818cf8"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <path
              d={portfolioLine}
              fill="none"
              stroke="url(#portfolioStroke)"
              strokeWidth="2.6"
              strokeLinejoin="round"
              strokeLinecap="round"
            />

            {/* X-axis labels & interactive hover targets */}
            {points.map((p, i) => {
              const x = xFor(i);
              const showLabel =
                points.length <= 7 || i % 2 === 0 || i === points.length - 1;
              const isHovered = hoverIdx === i;
              return (
                <g key={`${p.label}-${i}`}>
                  {showLabel && (
                    <text
                      x={x}
                      y={height - 8}
                      textAnchor="middle"
                      fill="#94a3b8"
                      fontSize="10"
                    >
                      {p.label}
                    </text>
                  )}
                  {isHovered && (
                    <>
                      <line
                        x1={x}
                        y1={padTop}
                        x2={x}
                        y2={padTop + innerH}
                        stroke="rgba(34, 211, 238, 0.35)"
                        strokeDasharray="3 3"
                      />
                      <circle cx={x} cy={yFor(p.portfolioEur)} r="4.5" fill="#34d399" stroke="#ecfeff" strokeWidth="1.5" />
                      <circle cx={x} cy={yFor(p.solBenchmarkEur)} r="3.5" fill="#818cf8" stroke="#eef2ff" strokeWidth="1.2" />
                    </>
                  )}
                  <rect
                    x={x - innerW / (points.length * 2)}
                    y={padTop}
                    width={innerW / points.length}
                    height={innerH}
                    fill="transparent"
                    onMouseEnter={() => setHoverIdx(i)}
                    onMouseLeave={() => setHoverIdx(null)}
                  />
                </g>
              );
            })}
          </svg>
        </div>

        {/* Right summary metrics */}
        <div className="flex flex-row justify-between gap-2.5 border-t border-cyan-400/10 pt-3 xl:flex-col xl:justify-center xl:border-t-0 xl:border-l xl:pt-0 xl:pl-4">
          <div>
            <div className="text-lg font-bold text-emerald-400 tabular-nums">
              +{series.totalReturnPct.toFixed(1)}%
            </div>
            <div className="text-[11px] text-slate-400">Total Return (Demo)</div>
          </div>
          <div>
            <div className="text-base font-bold text-cyan-300 tabular-nums">
              +{series.weekReturnPct.toFixed(1)}%
            </div>
            <div className="text-[11px] text-slate-400">This Week (Demo)</div>
          </div>
          <div>
            <div className="text-base font-bold text-teal-300 tabular-nums">
              +{series.todayReturnPct.toFixed(1)}%
            </div>
            <div className="text-[11px] text-slate-400">Today (Demo)</div>
          </div>
        </div>
      </div>
    </div>
  );
}
