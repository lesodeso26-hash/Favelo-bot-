import { useState } from "react";
import {
  DEFAULT_SCORING_CONFIG,
  createDefaultTraderCopyConfig,
  resolveEffectiveTraderLimits,
  type PaperAllocationPlan,
  type RankedTraderEntry,
  type StrategyValidationReport,
  type TraderCopyConfig,
} from "../modules/trader-selection";
import type { RiskSettingsState } from "../types/domain";

interface Phase7PanelProps {
  mode: "traders" | "statistics" | "system";
  rankedTraders: RankedTraderEntry[];
  copyConfigsByTraderId: Record<string, TraderCopyConfig>;
  globalRiskSettings: RiskSettingsState;
  allocationPlan: PaperAllocationPlan;
  validationReport: StrategyValidationReport;
  onUpdateTraderCopyConfig: (next: TraderCopyConfig) => void;
}

function categoryTone(cat: RankedTraderEntry["score"]["rankingCategory"]): string {
  switch (cat) {
    case "Top Performing":
      return "bg-emerald-500/20 text-emerald-300";
    case "Consistent":
      return "bg-cyan-500/20 text-cyan-300";
    case "High Risk":
      return "bg-rose-500/20 text-rose-300";
    case "Declining Performance":
      return "bg-amber-500/20 text-amber-300";
    case "Temporarily Suspended":
      return "bg-rose-500/15 text-rose-200";
    default:
      return "bg-slate-700/70 text-slate-300";
  }
}

function confidenceTone(level: "LOW" | "MEDIUM" | "HIGH"): string {
  if (level === "HIGH") return "bg-emerald-500/15 text-emerald-300";
  if (level === "MEDIUM") return "bg-cyan-500/15 text-cyan-300";
  return "bg-amber-500/15 text-amber-300";
}

export function Phase7TraderSelectionPanel({
  mode,
  rankedTraders,
  copyConfigsByTraderId,
  globalRiskSettings,
  allocationPlan,
  validationReport,
  onUpdateTraderCopyConfig,
}: Phase7PanelProps) {
  const [selectedTraderId, setSelectedTraderId] = useState<string | null>(null);

  if (mode === "traders") {
    return (
      <div className="space-y-4">
        <div className="favelo-card rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-white">
                  Intelligent Trader Ranking &amp; Copy Selection
                </h3>
                <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-cyan-300">
                  PAPER ONLY · EXPLICIT ACTIVATION
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Deterministic scoring across verified on-chain data and persisted PAPER copy
                performance. High scores never auto-enable copying.
              </p>
            </div>
          </div>

          {rankedTraders.length === 0 ? (
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
              No monitored traders evaluated yet. Add a Solana wallet to the watchlist or sign in to
              load persisted traders.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                  <tr>
                    <th className="py-1.5 pr-3">#</th>
                    <th className="py-1.5 pr-3">Trader &amp; Category</th>
                    <th className="py-1.5 pr-3">Score / Conf</th>
                    <th className="py-1.5 pr-3">Trend &amp; Risk</th>
                    <th className="py-1.5 pr-3">Wallet (On-Chain)</th>
                    <th className="py-1.5 pr-3">Copy (PAPER)</th>
                    <th className="py-1.5">Copy Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-200">
                  {rankedTraders.map((entry) => {
                    const s = entry.score;
                    const cfg =
                      copyConfigsByTraderId[entry.traderId] ??
                      createDefaultTraderCopyConfig(entry.traderId);
                    const effective = resolveEffectiveTraderLimits(cfg, globalRiskSettings);
                    const expanded = selectedTraderId === entry.traderId;

                    return (
                      <tr key={entry.traderId} className="align-top">
                        <td className="py-2 pr-3 font-mono text-slate-400">#{entry.rank}</td>
                        <td className="py-2 pr-3">
                          <div className="font-medium text-white">{entry.traderName}</div>
                          <span
                            className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${categoryTone(s.rankingCategory)}`}
                          >
                            {s.rankingCategory}
                          </span>
                          {entry.rankingChangeReason && (
                            <div className="mt-1 text-[10px] text-cyan-300">
                              {entry.rankingChangeReason}
                            </div>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <div className="font-semibold text-white">
                            {s.overallScore.toFixed(1)} / 100
                          </div>
                          <span
                            className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${confidenceTone(s.dataQuality.confidenceLevel)}`}
                          >
                            {s.dataQuality.confidenceLevel} · {s.dataQuality.sampleSize} samples (
                            {s.dataQuality.dataCoveragePct.toFixed(0)}%)
                          </span>
                        </td>
                        <td className="py-2 pr-3">
                          <div className="text-[11px] text-slate-200">{s.performanceTrend}</div>
                          <div className="text-[10px] text-slate-400">
                            Risk: {s.riskClassification}
                          </div>
                        </td>
                        <td className="py-2 pr-3 text-[11px]">
                          <div>
                            PnL:{" "}
                            {s.originalWalletPerformance.realizedPnlPct !== null
                              ? `${s.originalWalletPerformance.realizedPnlPct >= 0 ? "+" : ""}${s.originalWalletPerformance.realizedPnlPct.toFixed(1)}%`
                              : "N/A"}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {s.originalWalletPerformance.verifiedTransactions} verified txs
                          </div>
                        </td>
                        <td className="py-2 pr-3 text-[11px]">
                          <div
                            className={
                              s.simulatedCopyPerformance.realizedPnlSol > 0
                                ? "text-emerald-400"
                                : s.simulatedCopyPerformance.realizedPnlSol < 0
                                  ? "text-rose-400"
                                  : "text-slate-300"
                            }
                          >
                            {s.simulatedCopyPerformance.realizedPnlSol >= 0 ? "+" : ""}
                            {s.simulatedCopyPerformance.realizedPnlSol.toFixed(4)} SOL
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {s.simulatedCopyPerformance.closedCopiedTrades} closed · WR{" "}
                            {s.simulatedCopyPerformance.winRatePct !== null
                              ? `${s.simulatedCopyPerformance.winRatePct.toFixed(0)}%`
                              : "N/A"}
                          </div>
                        </td>
                        <td className="py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateTraderCopyConfig({
                                  ...cfg,
                                  copyEnabled: !cfg.copyEnabled,
                                  activatedByUserAt: !cfg.copyEnabled
                                    ? (cfg.activatedByUserAt ?? new Date().toISOString())
                                    : cfg.activatedByUserAt,
                                  updatedAt: new Date().toISOString(),
                                })
                              }
                              className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                                cfg.copyEnabled
                                  ? "bg-emerald-500/20 text-emerald-300"
                                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                              }`}
                            >
                              {cfg.copyEnabled ? "Copy ON" : "Copy OFF"}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateTraderCopyConfig({
                                  ...cfg,
                                  isPaused: !cfg.isPaused,
                                  pauseReason: !cfg.isPaused ? "Paused manually by operator" : null,
                                  updatedAt: new Date().toISOString(),
                                })
                              }
                              className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                                cfg.isPaused
                                  ? "bg-amber-500/20 text-amber-300"
                                  : "bg-slate-800 text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              {cfg.isPaused ? "Resume" : "Pause"}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedTraderId(expanded ? null : entry.traderId)
                              }
                              className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-cyan-300 hover:bg-slate-800"
                            >
                              {expanded ? "Hide" : "Configure"}
                            </button>
                          </div>

                          {expanded && (
                            <div className="mt-2 space-y-2 rounded-lg border border-slate-800 bg-slate-950/80 p-2.5 text-[11px]">
                              <div className="grid grid-cols-2 gap-2">
                                <label className="block">
                                  <span className="text-slate-400">Size Multiplier</span>
                                  <input
                                    type="number"
                                    step="0.1"
                                    min="0.1"
                                    max="3"
                                    value={cfg.positionSizeMultiplier}
                                    onChange={(e) =>
                                      onUpdateTraderCopyConfig({
                                        ...cfg,
                                        positionSizeMultiplier: Math.max(
                                          0.1,
                                          Math.min(3, Number(e.target.value) || 1),
                                        ),
                                        updatedAt: new Date().toISOString(),
                                      })
                                    }
                                    className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-white"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-slate-400">Max Exposure %</span>
                                  <input
                                    type="number"
                                    step="1"
                                    min="1"
                                    max="100"
                                    value={cfg.maxExposurePct}
                                    onChange={(e) =>
                                      onUpdateTraderCopyConfig({
                                        ...cfg,
                                        maxExposurePct: Math.max(
                                          1,
                                          Math.min(100, Number(e.target.value) || 15),
                                        ),
                                        updatedAt: new Date().toISOString(),
                                      })
                                    }
                                    className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-white"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-slate-400">Max Open Pos</span>
                                  <input
                                    type="number"
                                    step="1"
                                    min="1"
                                    max="50"
                                    value={cfg.maxOpenPositions}
                                    onChange={(e) =>
                                      onUpdateTraderCopyConfig({
                                        ...cfg,
                                        maxOpenPositions: Math.max(
                                          1,
                                          Math.min(50, Math.floor(Number(e.target.value) || 3)),
                                        ),
                                        updatedAt: new Date().toISOString(),
                                      })
                                    }
                                    className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-white"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-slate-400">Min Liquidity (SOL)</span>
                                  <input
                                    type="number"
                                    step="5"
                                    min="0"
                                    value={cfg.minLiquiditySol}
                                    onChange={(e) =>
                                      onUpdateTraderCopyConfig({
                                        ...cfg,
                                        minLiquiditySol: Math.max(0, Number(e.target.value) || 0),
                                        updatedAt: new Date().toISOString(),
                                      })
                                    }
                                    className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-white"
                                  />
                                </label>
                              </div>

                              {effective.clampedByGlobalLimits.length > 0 && (
                                <div className="rounded border border-amber-500/30 bg-amber-500/10 p-1.5 text-[10px] text-amber-200">
                                  Global safety override active:{" "}
                                  {effective.clampedByGlobalLimits.join(" · ")}
                                </div>
                              )}

                              {s.dataQuality.warnings.length > 0 && (
                                <div className="space-y-0.5 text-[10px] text-amber-300">
                                  {s.dataQuality.warnings.map((w, idx) => (
                                    <div key={idx}>• {w}</div>
                                  ))}
                                </div>
                              )}

                              {entry.warnings.length > 0 && (
                                <div className="space-y-0.5 text-[10px] text-rose-300">
                                  {entry.warnings.map((w) => (
                                    <div key={w.id}>⚠ {w.title}</div>
                                  ))}
                                </div>
                              )}
                            </div>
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
      </div>
    );
  }

  if (mode === "statistics") {
    return (
      <div className="space-y-4">
        {/* Suggested vs Actual PAPER Allocation */}
        <div className="favelo-card rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-white">
                  Intelligent Paper Allocation — Suggested vs Actual
                </h3>
                <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-cyan-300">
                  PAPER · SUGGESTION ONLY
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Deterministic risk-adjusted distribution suggestions. Never auto-modifies trader
                settings or overrides global limits.
              </p>
            </div>
            <div className="text-right text-xs text-slate-300">
              <div>
                Suggested: <strong className="text-cyan-300">{allocationPlan.totalSuggestedSol.toFixed(2)} SOL</strong>{" "}
                ({allocationPlan.totalSuggestedPct.toFixed(1)}%)
              </div>
              <div className="text-[11px] text-slate-400">
                Actual Open: {allocationPlan.totalActualSol.toFixed(2)} SOL (
                {allocationPlan.totalActualPct.toFixed(1)}%) · Reserve:{" "}
                {allocationPlan.unallocatedReserveSol.toFixed(2)} SOL
              </div>
            </div>
          </div>

          {allocationPlan.recommendations.length === 0 ? (
            <p className="text-xs text-slate-400">No monitored traders available for allocation analysis.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                  <tr>
                    <th className="py-1.5 pr-3">Trader</th>
                    <th className="py-1.5 pr-3">Suggested (PAPER)</th>
                    <th className="py-1.5 pr-3">Actual Open (PAPER)</th>
                    <th className="py-1.5 pr-3">Status</th>
                    <th className="py-1.5">Rationale</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-200">
                  {allocationPlan.recommendations.map((rec) => (
                    <tr key={rec.traderId}>
                      <td className="py-1.5 pr-3 font-medium text-white">{rec.traderName}</td>
                      <td className="py-1.5 pr-3 text-cyan-300">
                        {rec.suggestedAllocationSol.toFixed(2)} SOL ({rec.suggestedAllocationPct.toFixed(1)}%)
                      </td>
                      <td className="py-1.5 pr-3 text-slate-300">
                        {rec.actualAllocationSol.toFixed(2)} SOL ({rec.actualAllocationPct.toFixed(1)}%)
                      </td>
                      <td className="py-1.5 pr-3 text-[11px]">
                        {rec.copyEnabled ? (rec.isPaused ? "Paused" : "Active") : "Copy OFF"}
                      </td>
                      <td className="py-1.5 text-[11px] text-slate-400">{rec.rationale}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Chronological Strategy Validation */}
        <div className="favelo-card rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-white">
                  Chronological Strategy Validation (No Look-Ahead Bias)
                </h3>
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                  PAPER · TRAIN/TEST SPLIT
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">{validationReport.disclaimer}</p>
            </div>
            <span
              className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${
                validationReport.overfittingRisk === "LOW"
                  ? "bg-emerald-500/15 text-emerald-300"
                  : validationReport.overfittingRisk === "HIGH"
                    ? "bg-rose-500/20 text-rose-300"
                    : "bg-amber-500/15 text-amber-300"
              }`}
            >
              Overfitting Risk: {validationReport.overfittingRisk}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Train / Test Samples</div>
              <div className="mt-0.5 text-sm font-semibold text-white">
                {validationReport.trainSampleSize} / {validationReport.testSampleSize}
              </div>
              <div className="text-[10px] text-slate-500">
                Coverage: {validationReport.dataCoveragePct.toFixed(0)}%
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Optimized Test Return</div>
              <div className="mt-0.5 text-sm font-semibold text-cyan-300">
                {validationReport.optimizedTest.tradesEvaluated > 0
                  ? `${validationReport.optimizedTest.netReturnPct >= 0 ? "+" : ""}${validationReport.optimizedTest.netReturnPct.toFixed(2)}%`
                  : "N/A"}
              </div>
              <div className="text-[10px] text-slate-500">
                Max DD: {validationReport.optimizedTest.maxDrawdownPct.toFixed(2)}%
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Unoptimized Baseline</div>
              <div className="mt-0.5 text-sm font-semibold text-slate-200">
                {validationReport.baselineTest.tradesEvaluated > 0
                  ? `${validationReport.baselineTest.netReturnPct >= 0 ? "+" : ""}${validationReport.baselineTest.netReturnPct.toFixed(2)}%`
                  : "N/A"}
              </div>
              <div className="text-[10px] text-slate-500">
                Max DD: {validationReport.baselineTest.maxDrawdownPct.toFixed(2)}%
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Outperformance (Test)</div>
              <div className="mt-0.5 text-sm font-semibold text-white">
                {validationReport.outperformancePct !== null
                  ? `${validationReport.outperformancePct >= 0 ? "+" : ""}${validationReport.outperformancePct.toFixed(2)}%`
                  : "N/A"}
              </div>
              <div className="text-[10px] text-slate-500">
                Fees+Slip: {validationReport.optimizedTest.totalFeesAndSlippageSol.toFixed(4)} SOL
              </div>
            </div>
          </div>

          {validationReport.overfittingNotes.length > 0 && (
            <ul className="mt-3 space-y-1 text-[11px] text-slate-400">
              {validationReport.overfittingNotes.map((note, idx) => (
                <li key={idx}>• {note}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  }

  // mode === "system": Scoring Methodology & Deterministic Weights Transparency
  return (
    <div className="favelo-card rounded-2xl p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">
            Phase 7 Trader Scoring Engine ({DEFAULT_SCORING_CONFIG.version})
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">
            100% deterministic, explainable scoring (€0/month, zero external AI APIs). Missing data
            is never invented or treated as zero profit.
          </p>
        </div>
        <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
          Min {DEFAULT_SCORING_CONFIG.minSampleSize} · High Conf{" "}
          {DEFAULT_SCORING_CONFIG.highConfidenceSampleSize} samples
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {Object.entries(DEFAULT_SCORING_CONFIG.weights).map(([key, weight]) => (
          <div
            key={key}
            className="rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-xs"
          >
            <div className="truncate text-[11px] text-slate-400">{key}</div>
            <div className="mt-0.5 font-semibold text-white">{weight}%</div>
          </div>
        ))}
      </div>
    </div>
  );
}
