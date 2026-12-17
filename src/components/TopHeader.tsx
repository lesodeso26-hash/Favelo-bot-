import { Lock, Menu } from "lucide-react";
import { FaveloMascot, SolanaMark } from "./BrandLogo";

interface TopHeaderProps {
  walletBalanceSol: number;
  solEurRate: number;
  emergencyStopped: boolean;
  uptimeLabel: string;
  onToggleEmergencyStop: () => void;
  onToggleMobileNav: () => void;
}

export function TopHeader({
  walletBalanceSol,
  solEurRate,
  emergencyStopped,
  uptimeLabel,
  onToggleEmergencyStop,
  onToggleMobileNav,
}: TopHeaderProps) {
  const walletEur = walletBalanceSol * solEurRate;

  return (
    <header className="sticky top-0 z-30 border-b border-cyan-400/15 bg-[#060e1f]/95 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 lg:px-5">
        {/* Left: Brand + Tagline */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onToggleMobileNav}
            aria-label="Toggle navigation"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-400/20 bg-slate-900/70 text-cyan-300 lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>

          <div className="flex items-center gap-3">
            <FaveloMascot className="h-10 w-10 shrink-0 drop-shadow-[0_0_12px_rgba(34,211,238,0.45)]" />
            <div className="leading-tight">
              <div className="font-display bg-gradient-to-r from-cyan-300 via-teal-300 to-emerald-400 bg-clip-text text-xl font-bold tracking-wider text-transparent">
                FAVELO BOT
              </div>
              <div className="text-[10px] font-semibold tracking-[0.22em] text-slate-300/90">
                COPY TRADING BOT
              </div>
            </div>
          </div>

          <div className="hidden h-8 w-px bg-cyan-400/20 xl:block" />

          <p className="hidden max-w-[230px] text-xs leading-snug text-slate-300/85 xl:block">
            Copy top Solana traders.
            <br />
            Automated. 24/7. <span className="text-cyan-300 font-medium">Paper Mode.</span>
          </p>
        </div>

        {/* Right: System Status, Wallet Balance, Live Trading (Disabled), Red STOP */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* System Online Pill */}
          <div className="favelo-card hidden items-center gap-2.5 rounded-xl px-3.5 py-2 sm:flex">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                emergencyStopped
                  ? "bg-rose-500 shadow-[0_0_10px_#f43f5e]"
                  : "bg-emerald-400 shadow-[0_0_10px_#34d399]"
              }`}
            />
            <div className="leading-tight">
              <div className="text-xs font-semibold text-slate-100">
                {emergencyStopped ? "Buys Halted" : "System Online"}
              </div>
              <div className="text-[10px] text-slate-400 tabular-nums">
                Session: {uptimeLabel}
              </div>
            </div>
          </div>

          {/* Wallet Balance (Paper Demo) */}
          <div className="favelo-card hidden items-center gap-2.5 rounded-xl px-3.5 py-1.5 md:flex">
            <SolanaMark className="h-6 w-6 shrink-0" />
            <div className="leading-tight">
              <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                <span>Wallet Balance</span>
                <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-semibold text-amber-300">
                  DEMO
                </span>
              </div>
              <div className="text-sm font-bold text-white tabular-nums">
                {walletBalanceSol.toFixed(2)} SOL
              </div>
              <div className="text-[10px] text-slate-400 tabular-nums">
                ≈ {walletEur.toLocaleString("de-DE", { maximumFractionDigits: 2 })} €
              </div>
            </div>
          </div>

          {/* Live Trading Indicator — HARD DISABLED in Phase 0 */}
          <div
            className="favelo-card flex items-center gap-3 rounded-xl border-amber-400/25 px-3.5 py-2"
            title="Live trading is permanently disabled in Phase 0 (Paper Trading Only)."
          >
            <div className="leading-tight">
              <div className="flex items-center gap-1 text-xs font-semibold text-slate-200">
                <span>Live Trading</span>
                <Lock className="h-3 w-3 text-amber-400" />
              </div>
              <div className="mt-0.5 flex items-center gap-2">
                <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300">
                  Paper Only
                </span>
                {/* Locked OFF toggle */}
                <button
                  type="button"
                  disabled
                  aria-label="Live trading disabled in Phase 0"
                  aria-pressed={false}
                  className="relative inline-flex h-4 w-8 cursor-not-allowed items-center rounded-full bg-slate-700/90 p-0.5 opacity-80"
                >
                  <span className="h-3 w-3 translate-x-0 rounded-full bg-slate-400 shadow" />
                </button>
              </div>
            </div>
          </div>

          {/* Red STOP Button */}
          <button
            type="button"
            onClick={onToggleEmergencyStop}
            className={`group flex items-center gap-2 rounded-xl px-4 py-2 text-left transition ${
              emergencyStopped
                ? "border border-amber-400/50 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30"
                : "bg-gradient-to-b from-rose-500 to-red-600 text-white shadow-[0_0_24px_-4px_rgba(239,68,68,0.75)] hover:from-rose-400 hover:to-red-500"
            }`}
          >
            <span
              className={`h-3.5 w-3.5 rounded-full ${
                emergencyStopped ? "bg-amber-300" : "bg-white shadow-sm"
              }`}
            />
            <div className="leading-tight">
              <div className="text-sm font-extrabold tracking-wide">
                {emergencyStopped ? "RESUME" : "STOP"}
              </div>
              <div className="text-[10px] opacity-90">
                {emergencyStopped ? "Resume paper buys" : "Pause all buys"}
              </div>
            </div>
          </button>
        </div>
      </div>
    </header>
  );
}
