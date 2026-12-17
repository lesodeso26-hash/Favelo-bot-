import { Flame } from "lucide-react";
import type { RiskLevel, TopTokenItem } from "../types/domain";

interface TopTokensCardProps {
  tokens: TopTokenItem[];
  onViewAll: () => void;
  dataSourceLabel?: "REAL DATA" | "DEMO DATA" | "NOT CONFIGURED" | "UNAVAILABLE";
}

const RISK_BADGE_STYLES: Record<RiskLevel, string> = {
  Low: "border-emerald-400/30 bg-emerald-500/15 text-emerald-300",
  Medium: "border-amber-400/30 bg-amber-500/15 text-amber-300",
  High: "border-rose-400/30 bg-rose-500/15 text-rose-300",
};

export function TopTokensCard({
  tokens,
  onViewAll,
  dataSourceLabel = "DEMO DATA",
}: TopTokensCardProps) {
  const isReal = dataSourceLabel === "REAL DATA";
  return (
    <div className="favelo-card flex flex-col rounded-2xl p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flame className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-white">Top Tokens</h2>
          <span className="hidden text-[11px] text-slate-400 sm:inline">(by signal volume)</span>
          <span
            className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${
              isReal ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"
            }`}
          >
            {dataSourceLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={onViewAll}
          className="text-xs font-medium text-cyan-300 hover:text-cyan-200"
        >
          View all &gt;
        </button>
      </div>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-cyan-400/10 text-[11px] text-slate-400">
              <th className="pb-2 pr-2 font-medium">#</th>
              <th className="pb-2 pr-2 font-medium">Token</th>
              <th className="pb-2 pr-2 font-medium">Symbol</th>
              <th className="pb-2 pr-2 font-medium">24h</th>
              <th className="pb-2 pr-2 font-medium">Volume</th>
              <th className="pb-2 text-right font-medium">Risk</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-cyan-400/8">
            {tokens.map((token) => (
              <tr key={token.symbol} className="hover:bg-cyan-500/5">
                <td className="py-1.5 pr-2 text-slate-400 tabular-nums">{token.rank}</td>
                <td className="py-1.5 pr-2">
                  <div className="flex items-center gap-1.5">
                    <span>{token.emoji}</span>
                    <span className="font-medium text-slate-100">{token.name}</span>
                  </div>
                </td>
                <td className="py-1.5 pr-2 text-[11px] text-slate-300">{token.symbol}</td>
                <td className="py-1.5 pr-2 font-semibold text-emerald-400 tabular-nums">
                  +{token.change24hPct}%
                </td>
                <td className="py-1.5 pr-2 text-slate-200 tabular-nums">{token.volumeSol} SOL</td>
                <td className="py-1.5 text-right">
                  <span
                    className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-semibold ${RISK_BADGE_STYLES[token.risk]}`}
                  >
                    {token.risk}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
