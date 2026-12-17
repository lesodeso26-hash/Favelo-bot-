import { ShieldCheck } from "lucide-react";
import type { RiskMode, RiskSettingsState } from "../types/domain";

interface RiskManagementCardProps {
  settings: RiskSettingsState;
  onChange: (next: RiskSettingsState) => void;
  onOpenSettings: () => void;
  persistenceBadge?: {
    label: string;
    tone: "emerald" | "amber" | "rose" | "cyan";
  };
}

export function RiskManagementCard({
  settings,
  onChange,
  onOpenSettings,
  persistenceBadge,
}: RiskManagementCardProps) {
  const update = <K extends keyof RiskSettingsState>(key: K, value: RiskSettingsState[K]) => {
    onChange({ ...settings, [key]: value });
  };

  const badgeStyles: Record<"emerald" | "amber" | "rose" | "cyan", string> = {
    emerald: "bg-emerald-500/15 text-emerald-300",
    amber: "bg-amber-500/15 text-amber-300",
    rose: "bg-rose-500/15 text-rose-300",
    cyan: "bg-cyan-500/15 text-cyan-300",
  };

  return (
    <div className="favelo-card flex flex-col justify-between rounded-2xl p-4">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-white">Risk Management</h2>
            {persistenceBadge && (
              <span
                className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${badgeStyles[persistenceBadge.tone]}`}
              >
                {persistenceBadge.label}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="rounded-lg border border-cyan-400/25 bg-slate-900/70 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:border-cyan-400/50"
          >
            Settings
          </button>
        </div>

        <div className="mt-3.5 space-y-2.5 text-xs">
          {/* Risk per Trade */}
          <div className="grid grid-cols-[125px_54px_1fr] items-center gap-2">
            <label htmlFor="risk-per-trade" className="text-slate-300">
              Risk per Trade
            </label>
            <span className="text-right font-semibold text-white tabular-nums">
              {settings.riskPerTradePct.toFixed(1)}%
            </span>
            <input
              id="risk-per-trade"
              type="range"
              min={0.5}
              max={15}
              step={0.5}
              value={settings.riskPerTradePct}
              onChange={(e) => update("riskPerTradePct", Number(e.target.value))}
              className="favelo-slider w-full"
            />
          </div>

          {/* Max Position Size */}
          <div className="grid grid-cols-[125px_54px_1fr] items-center gap-2">
            <label htmlFor="max-pos-size" className="text-slate-300">
              Max Position Size
            </label>
            <span className="text-right font-semibold text-white tabular-nums">
              {settings.maxPositionSizePct.toFixed(1)}%
            </span>
            <input
              id="max-pos-size"
              type="range"
              min={1}
              max={25}
              step={0.5}
              value={settings.maxPositionSizePct}
              onChange={(e) => update("maxPositionSizePct", Number(e.target.value))}
              className="favelo-slider w-full"
            />
          </div>

          {/* Stop-Loss */}
          <div className="grid grid-cols-[125px_54px_1fr] items-center gap-2">
            <label htmlFor="stop-loss" className="text-slate-300">
              Stop-Loss (pos.)
            </label>
            <span className="text-right font-semibold text-rose-400 tabular-nums">
              {settings.stopLossPct.toFixed(1)}%
            </span>
            <input
              id="stop-loss"
              type="range"
              min={-50}
              max={-2}
              step={1}
              value={settings.stopLossPct}
              onChange={(e) => update("stopLossPct", Number(e.target.value))}
              className="favelo-slider w-full"
            />
          </div>

          {/* Take-Profit */}
          <div className="grid grid-cols-[125px_54px_1fr] items-center gap-2">
            <label htmlFor="take-profit" className="text-slate-300">
              Take-Profit (opt.)
            </label>
            <span className="text-right font-semibold text-emerald-400 tabular-nums">
              +{settings.takeProfitPct.toFixed(1)}%
            </span>
            <input
              id="take-profit"
              type="range"
              min={5}
              max={150}
              step={5}
              value={settings.takeProfitPct}
              onChange={(e) => update("takeProfitPct", Number(e.target.value))}
              className="favelo-slider w-full"
            />
          </div>

          {/* Daily Loss Limit */}
          <div className="grid grid-cols-[125px_54px_1fr] items-center gap-2">
            <label htmlFor="daily-loss" className="text-slate-300">
              Daily Loss Limit
            </label>
            <span className="text-right font-semibold text-rose-400 tabular-nums">
              {settings.dailyLossLimitPct.toFixed(1)}%
            </span>
            <input
              id="daily-loss"
              type="range"
              min={-50}
              max={-5}
              step={1}
              value={settings.dailyLossLimitPct}
              onChange={(e) => update("dailyLossLimitPct", Number(e.target.value))}
              className="favelo-slider w-full"
            />
          </div>

          {/* Max Open Positions */}
          <div className="grid grid-cols-[125px_54px_1fr] items-center gap-2">
            <label htmlFor="max-open-pos" className="text-slate-300">
              Max Open Pos.
            </label>
            <span className="text-right font-semibold text-white tabular-nums">
              {settings.maxOpenPositions}
            </span>
            <input
              id="max-open-pos"
              type="range"
              min={1}
              max={settings.maxPositionsCap}
              step={1}
              value={settings.maxOpenPositions}
              onChange={(e) => update("maxOpenPositions", Number(e.target.value))}
              className="favelo-slider w-full"
            />
          </div>
        </div>
      </div>

      {/* Bottom Risk Mode & Filters */}
      <div className="mt-4 space-y-2.5 border-t border-cyan-400/10 pt-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="risk-mode" className="text-slate-300">
            Risk Mode
          </label>
          <select
            id="risk-mode"
            value={settings.riskMode}
            onChange={(e) => update("riskMode", e.target.value as RiskMode)}
            className="rounded-lg border border-cyan-400/20 bg-slate-900/90 px-2.5 py-1 text-xs font-medium text-slate-100 outline-none focus:border-cyan-400"
          >
            <option value="Conservative">Conservative</option>
            <option value="Normal">Normal</option>
            <option value="Aggressive">Aggressive</option>
          </select>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-slate-300">Verified Tokens Only</span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.verifiedTokensOnly}
            onClick={() => update("verifiedTokensOnly", !settings.verifiedTokensOnly)}
            className="flex items-center gap-2"
          >
            <span className="text-[11px] font-medium text-slate-300">
              {settings.verifiedTokensOnly ? "Active" : "Off"}
            </span>
            <span
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition ${
                settings.verifiedTokensOnly ? "bg-emerald-500" : "bg-slate-700"
              }`}
            >
              <span
                className={`h-3.5 w-3.5 rounded-full bg-white shadow transition ${
                  settings.verifiedTokensOnly ? "translate-x-4.5" : "translate-x-1"
                }`}
              />
            </span>
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-slate-300">Anti-Scam Filter</span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.antiScamFilter}
            onClick={() => update("antiScamFilter", !settings.antiScamFilter)}
            className="flex items-center gap-2"
          >
            <span className="text-[11px] font-medium text-slate-300">
              {settings.antiScamFilter ? "Active" : "Off"}
            </span>
            <span
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition ${
                settings.antiScamFilter ? "bg-emerald-500" : "bg-slate-700"
              }`}
            >
              <span
                className={`h-3.5 w-3.5 rounded-full bg-white shadow transition ${
                  settings.antiScamFilter ? "translate-x-4.5" : "translate-x-1"
                }`}
              />
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
