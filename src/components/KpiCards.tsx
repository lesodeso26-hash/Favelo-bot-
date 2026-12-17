import { Clock, Coins, Target, TrendingUp, Wallet } from "lucide-react";

interface KpiCardsProps {
  totalWalletSol: number;
  availableCapitalSol: number;
  realizedPnlSol: number;
  realizedPnlPct: number;
  unrealizedPnlSol: number;
  unrealizedPnlPct: number;
  walletChange24hPct: number;
  availableChange24hPct: number;
  activePositionsCount: number;
  maxPositionsCap: number;
  solEurRate: number;
}

export function KpiCards({
  totalWalletSol,
  availableCapitalSol,
  realizedPnlSol,
  realizedPnlPct,
  unrealizedPnlSol,
  unrealizedPnlPct,
  walletChange24hPct,
  availableChange24hPct,
  activePositionsCount,
  maxPositionsCap,
  solEurRate,
}: KpiCardsProps) {
  const formatEur = (sol: number) =>
    `${sol >= 0 ? "" : "-"}${Math.abs(sol * solEurRate).toLocaleString("de-DE", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} €`;

  const usagePct = Math.min(100, Math.round((activePositionsCount / maxPositionsCap) * 100));

  return (
    <section aria-label="Wallet and Profit/Loss KPIs" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {/* 1. Total Wallet Value */}
      <div className="favelo-card favelo-card-glow rounded-2xl p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
            <Wallet className="h-4 w-4 text-emerald-400" />
            <span>Total Wallet Value</span>
          </div>
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
            DEMO
          </span>
        </div>
        <div className="mt-2.5 text-2xl font-bold text-white tabular-nums">
          {totalWalletSol.toFixed(2)} <span className="text-base font-semibold text-slate-300">SOL</span>
        </div>
        <div className="mt-1.5 flex items-center justify-between text-xs">
          <span className="text-slate-400 tabular-nums">≈ {formatEur(totalWalletSol)}</span>
          <span className="font-semibold text-emerald-400 tabular-nums">
            ▲ +{walletChange24hPct.toFixed(2)}%
          </span>
        </div>
      </div>

      {/* 2. Available Capital */}
      <div className="favelo-card rounded-2xl p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
            <Coins className="h-4 w-4 text-cyan-400" />
            <span>Available Capital</span>
          </div>
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
            DEMO
          </span>
        </div>
        <div className="mt-2.5 text-2xl font-bold text-white tabular-nums">
          {availableCapitalSol.toFixed(2)} <span className="text-base font-semibold text-slate-300">SOL</span>
        </div>
        <div className="mt-1.5 flex items-center justify-between text-xs">
          <span className="text-slate-400 tabular-nums">≈ {formatEur(availableCapitalSol)}</span>
          <span className="font-semibold text-emerald-400 tabular-nums">
            ▲ +{availableChange24hPct.toFixed(2)}%
          </span>
        </div>
      </div>

      {/* 3. Total P/L (Realized) */}
      <div className="favelo-card rounded-2xl p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
            <TrendingUp className="h-4 w-4 text-emerald-400" />
            <span>Total P/L (Realized)</span>
          </div>
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
            DEMO
          </span>
        </div>
        <div className="mt-2.5 text-2xl font-bold text-emerald-400 tabular-nums">
          {realizedPnlSol >= 0 ? "+" : ""}
          {realizedPnlSol.toFixed(2)} <span className="text-base font-semibold">SOL</span>
        </div>
        <div className="mt-1.5 flex items-center justify-between text-xs">
          <span className="text-slate-400 tabular-nums">
            ≈ {realizedPnlSol >= 0 ? "+" : ""}
            {formatEur(realizedPnlSol)}
          </span>
          <span className="font-semibold text-emerald-400 tabular-nums">
            ▲ +{realizedPnlPct.toFixed(1)}%
          </span>
        </div>
      </div>

      {/* 4. Total P/L (Unrealized) */}
      <div className="favelo-card rounded-2xl p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
            <Clock className="h-4 w-4 text-teal-300" />
            <span>Total P/L (Unrealized)</span>
          </div>
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
            DEMO
          </span>
        </div>
        <div
          className={`mt-2.5 text-2xl font-bold tabular-nums ${
            unrealizedPnlSol >= 0 ? "text-cyan-300" : "text-rose-400"
          }`}
        >
          {unrealizedPnlSol >= 0 ? "+" : ""}
          {unrealizedPnlSol.toFixed(2)} <span className="text-base font-semibold">SOL</span>
        </div>
        <div className="mt-1.5 flex items-center justify-between text-xs">
          <span className="text-slate-400 tabular-nums">
            ≈ {unrealizedPnlSol >= 0 ? "+" : ""}
            {formatEur(unrealizedPnlSol)}
          </span>
          <span
            className={`font-semibold tabular-nums ${
              unrealizedPnlSol >= 0 ? "text-emerald-400" : "text-rose-400"
            }`}
          >
            {unrealizedPnlSol >= 0 ? "▲" : "▼"} {unrealizedPnlPct >= 0 ? "+" : ""}
            {unrealizedPnlPct.toFixed(1)}%
          </span>
        </div>
      </div>

      {/* 5. Active Positions */}
      <div className="favelo-card rounded-2xl p-4 sm:col-span-2 xl:col-span-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
            <Target className="h-4 w-4 text-indigo-400" />
            <span>Active Positions</span>
          </div>
          <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-300">
            PAPER
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <span className="text-2xl font-bold text-white tabular-nums">{activePositionsCount}</span>
          <span className="text-xs text-slate-400">of {maxPositionsCap} max.</span>
        </div>
        <div className="mt-2.5 flex items-center gap-2.5">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-teal-400 to-cyan-400 transition-all"
              style={{ width: `${usagePct}%` }}
            />
          </div>
          <span className="text-xs font-semibold text-cyan-300 tabular-nums">{usagePct}%</span>
        </div>
      </div>
    </section>
  );
}
