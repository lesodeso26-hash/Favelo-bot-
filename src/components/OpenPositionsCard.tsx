import { useState } from "react";
import { Briefcase } from "lucide-react";
import type { PaperPosition } from "../types/domain";

interface OpenPositionsCardProps {
  positions: PaperPosition[];
  closedPositions?: PaperPosition[];
  onClosePosition: (positionId: string) => void;
  onEmergencyExitAll?: () => void;
  emergencyStopped?: boolean;
  emergencyPaperExitEnabled?: boolean;
  onResetDemo: () => void;
  onViewAll: () => void;
  dataSource?: "persisted" | "demo";
  isLoading?: boolean;
}

export function OpenPositionsCard({
  positions,
  closedPositions = [],
  onClosePosition,
  onEmergencyExitAll,
  emergencyStopped = false,
  emergencyPaperExitEnabled = true,
  onResetDemo,
  onViewAll,
  dataSource = "demo",
  isLoading = false,
}: OpenPositionsCardProps) {
  const [tab, setTab] = useState<"open" | "closed">("open");
  const visiblePositions = tab === "open" ? positions : closedPositions;

  return (
    <div className="favelo-card flex flex-col rounded-2xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Briefcase className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-white">
            {tab === "open" ? "Open Positions" : "Closed Positions"}
          </h2>
          <span
            className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${
              dataSource === "persisted"
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-amber-500/15 text-amber-300"
            }`}
          >
            {dataSource === "persisted" ? "PAPER · PERSISTED" : "PAPER DEMO"}
          </span>
          <div className="ml-1 inline-flex rounded-md border border-cyan-400/20 bg-slate-900/70 p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setTab("open")}
              className={`rounded px-1.5 py-0.5 font-medium transition ${
                tab === "open"
                  ? "bg-cyan-500/25 text-cyan-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Open ({positions.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("closed")}
              className={`rounded px-1.5 py-0.5 font-medium transition ${
                tab === "closed"
                  ? "bg-cyan-500/25 text-cyan-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Closed ({closedPositions.length})
            </button>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {emergencyStopped &&
            emergencyPaperExitEnabled &&
            positions.length > 0 &&
            onEmergencyExitAll && (
              <button
                type="button"
                onClick={onEmergencyExitAll}
                className="rounded-md border border-rose-400/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
                title="Separate configurable Emergency Paper-Exit: simulates closing all open paper positions"
              >
                Emergency Paper Exit
              </button>
            )}
          {tab === "open" && positions.length === 0 && dataSource === "demo" && !isLoading && (
            <button
              type="button"
              onClick={onResetDemo}
              className="rounded-md border border-cyan-400/30 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
            >
              Restore Demo Positions
            </button>
          )}
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs font-medium text-cyan-300 hover:text-cyan-200"
          >
            View all &gt;
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="mt-6 rounded-xl border border-cyan-400/15 bg-slate-900/40 py-10 text-center text-xs text-cyan-200">
          Loading persisted paper positions from Supabase...
        </div>
      ) : visiblePositions.length === 0 ? (
        <div className="mt-6 rounded-xl border border-dashed border-cyan-400/20 py-10 text-center text-xs text-slate-400">
          {tab === "closed" ? (
            <>No closed paper positions yet. Completed simulated exits will appear here.</>
          ) : dataSource === "persisted" ? (
            <>
              No open persisted paper positions yet. Verified copied paper entries will appear here.
            </>
          ) : (
            <>
              All demo paper positions have been closed. Click{" "}
              <strong className="text-cyan-300">Restore Demo Positions</strong> to reload the preview.
            </>
          )}
        </div>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-cyan-400/10 text-[11px] text-slate-400">
                <th className="pb-2 pr-2 font-medium">#</th>
                <th className="pb-2 pr-2 font-medium">Token</th>
                <th className="pb-2 pr-2 font-medium">Symbol</th>
                <th className="pb-2 pr-2 font-medium">Entry</th>
                <th className="pb-2 pr-2 font-medium">
                  {tab === "open" ? "Current" : "Exit"}
                </th>
                <th className="pb-2 pr-2 font-medium">P/L (PAPER)</th>
                <th className="pb-2 pr-2 font-medium">Size</th>
                <th className="pb-2 pr-2 font-medium">Status</th>
                <th className="pb-2 text-right font-medium">
                  {tab === "open" ? "Action" : "Reason"}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cyan-400/8">
              {visiblePositions.map((pos) => {
                const isProfit = pos.pnlPct >= 0;
                const displayPrice =
                  tab === "closed" && typeof pos.exitPrice === "number"
                    ? pos.exitPrice
                    : pos.currentPrice;
                return (
                  <tr key={pos.id} className="hover:bg-cyan-500/5">
                    <td className="py-2 pr-2 text-slate-400 tabular-nums">{pos.rank}</td>
                    <td className="py-2 pr-2">
                      <div className="flex flex-col">
                        <div className="flex items-center gap-1.5">
                          <span>{pos.emoji}</span>
                          <span className="font-medium text-slate-100">{pos.tokenName}</span>
                        </div>
                        {pos.sourceTraderName && (
                          <span className="text-[10px] text-cyan-300/80">
                            Copied: {pos.sourceTraderName}
                            {pos.partialExitCount && pos.partialExitCount > 0
                              ? ` · ${pos.partialExitCount} partial`
                              : ""}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 pr-2 text-[11px] text-slate-300">{pos.symbol}</td>
                    <td className="py-2 pr-2 text-slate-300 tabular-nums">
                      {pos.entryPrice.toFixed(5)}
                    </td>
                    <td className="py-2 pr-2 text-slate-200 tabular-nums">
                      {displayPrice.toFixed(5)}
                    </td>
                    <td
                      className={`py-2 pr-2 font-semibold tabular-nums ${
                        isProfit ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {isProfit ? "+" : ""}
                      {pos.pnlPct.toFixed(1)}%
                    </td>
                    <td className="py-2 pr-2 text-slate-200 tabular-nums">
                      {pos.sizeSol.toFixed(2)} SOL
                    </td>
                    <td className="py-2 pr-2">
                      <span
                        className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                          isProfit ? "text-emerald-400" : "text-rose-400"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            isProfit ? "bg-emerald-400" : "bg-rose-400"
                          }`}
                        />
                        {tab === "closed" ? "Closed" : pos.status}
                      </span>
                    </td>
                    <td className="py-2 text-right">
                      {tab === "open" ? (
                        <button
                          type="button"
                          onClick={() => onClosePosition(pos.id)}
                          className="rounded-lg border border-cyan-400/35 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:border-rose-400/50 hover:bg-rose-500/15 hover:text-rose-200"
                        >
                          Sell (Paper)
                        </button>
                      ) : (
                        <span className="text-[10px] text-slate-400">
                          {pos.closeReason ?? "paper_exit"}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
