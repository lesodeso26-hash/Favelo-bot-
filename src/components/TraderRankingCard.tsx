import { Trophy } from "lucide-react";
import type { TraderRankItem } from "../types/domain";

interface TraderRankingCardProps {
  traders: TraderRankItem[];
  onViewAll: () => void;
  dataSourceLabel?: "REAL DATA" | "DEMO DATA" | "NOT CONFIGURED" | "UNAVAILABLE";
}

export function TraderRankingCard({
  traders,
  onViewAll,
  dataSourceLabel = "DEMO DATA",
}: TraderRankingCardProps) {
  const isReal = dataSourceLabel === "REAL DATA";
  return (
    <div className="favelo-card flex flex-col rounded-2xl p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Trophy className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-white">Trader Ranking</h2>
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
              <th className="pb-2 pr-2 font-medium">Trader</th>
              <th className="pb-2 pr-2 font-medium">Profit</th>
              <th className="pb-2 pr-2 font-medium">Winrate</th>
              <th className="pb-2 text-right font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-cyan-400/8">
            {traders.map((trader) => (
              <tr key={trader.id} className="hover:bg-cyan-500/5">
                <td className="py-1.5 pr-2 text-slate-400 tabular-nums">{trader.rank}</td>
                <td className="py-1.5 pr-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br ${trader.avatarBg} text-xs`}
                    >
                      {trader.avatarEmoji}
                    </span>
                    <span className="font-medium text-slate-100">{trader.name}</span>
                  </div>
                </td>
                <td className="py-1.5 pr-2 font-semibold text-emerald-400 tabular-nums">
                  +{trader.profitPct.toFixed(1)}%
                </td>
                <td className="py-1.5 pr-2 text-slate-200 tabular-nums">{trader.winratePct}%</td>
                <td className="py-1.5 text-right">
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-400">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    {trader.status}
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
