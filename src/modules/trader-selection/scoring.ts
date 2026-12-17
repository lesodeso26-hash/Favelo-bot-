/**
 * Phase 7 — Deterministic, Explainable Trader Scoring, Data Quality,
 * Intelligent Ranking, and Performance Change Detection.
 *
 * Core principles:
 * - Strictly PAPER TRADING ONLY, €0/month, zero external AI APIs.
 * - Never invent missing metrics or treat missing data as 0 profit or a loss.
 * - Never assume detected transactions represent a wallet's complete trading history.
 * - Strictly separate Original Wallet Performance (on-chain) from Favelo Bot Copy Performance (PAPER).
 */

import { computePaperPerformanceAnalytics } from "../analytics";
import type {
  BotPositionRow,
  CopySignalRow,
  TrackedTraderRow,
  TraderEventRow,
  TraderPerformanceRow,
  TraderWalletRow,
  WalletSyncCheckpointRow,
} from "../database";
import type {
  ConfidenceLevel,
  DataQualityAssessment,
  MetricScoreItem,
  OriginalWalletSummary,
  PerformanceChangeWarning,
  PerformanceTrend,
  RankedTraderEntry,
  ScoringWeights,
  SimulatedCopySummary,
  TraderCopyConfig,
  TraderRankingCategory,
  TraderScoreBreakdown,
  TraderScoringConfig,
} from "./types";

export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = Object.freeze({
  profitability: 20,
  winRateAndProfitFactor: 18,
  drawdownControl: 16,
  consistency: 12,
  recentPerformance: 12,
  riskAndLiquidityQuality: 12,
  copiedPaperPerformance: 10,
});

export const DEFAULT_SCORING_CONFIG: TraderScoringConfig = Object.freeze({
  version: "v1.0.0",
  weights: DEFAULT_SCORING_WEIGHTS,
  minSampleSize: 10,
  highConfidenceSampleSize: 25,
  staleAfterHours: 72,
  maxSmallSamplePenalty: 25,
});

export interface TraderEvaluationInput {
  trader: TrackedTraderRow;
  wallets: TraderWalletRow[];
  events: TraderEventRow[];
  signals: CopySignalRow[];
  positions: BotPositionRow[];
  performance: TraderPerformanceRow[];
  checkpoints?: WalletSyncCheckpointRow[];
  copyConfig?: TraderCopyConfig | null;
  /** Optional liquidity telemetry per event/position (null = missing liquidity data) */
  tokenLiquidityByMint?: Record<string, number | null>;
  nowMs?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round(v: number, decimals = 2): number {
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}

export class TraderScoringEngine {
  private readonly config: TraderScoringConfig;

  constructor(config: Partial<TraderScoringConfig> = {}) {
    this.config = {
      ...DEFAULT_SCORING_CONFIG,
      ...config,
      weights: {
        ...DEFAULT_SCORING_WEIGHTS,
        ...(config.weights ?? {}),
      },
    };
  }

  public getConfig(): TraderScoringConfig {
    return this.config;
  }

  public evaluateTrader(input: TraderEvaluationInput): TraderScoreBreakdown {
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const walletAddrs = new Set(input.wallets.map((w) => w.public_address));
    const walletIds = new Set(input.wallets.map((w) => w.id));

    const traderEvents = input.events
      .filter((e) => walletIds.has(e.trader_wallet_id))
      .sort((a, b) => a.observed_at.localeCompare(b.observed_at));
    const eventIds = new Set(traderEvents.map((e) => e.id));
    const traderSignals = input.signals.filter((s) => eventIds.has(s.trader_event_id));

    const traderPositions = input.positions.filter(
      (p) =>
        p.source_trader_id === input.trader.id ||
        (p.source_wallet_address !== null &&
          p.source_wallet_address !== undefined &&
          walletAddrs.has(p.source_wallet_address)),
    );

    const traderCheckpoints = (input.checkpoints ?? []).filter(
      (c) => c.trader_id === input.trader.id || walletAddrs.has(c.wallet_address),
    );

    // 1. Original Wallet Performance (strictly separated on-chain data)
    const walletPerfRow =
      input.performance.find(
        (p) => p.trader_id === input.trader.id && p.window_label === "30d",
      ) ??
      input.performance.find((p) => p.trader_id === input.trader.id) ??
      null;

    const backfillCompleted =
      traderCheckpoints.length > 0 && traderCheckpoints.every((c) => c.backfill_completed);

    const lastSyncedAt =
      traderCheckpoints
        .map((c) => c.last_synced_at)
        .filter((v): v is string => Boolean(v))
        .sort()
        .at(-1) ??
      traderEvents.at(-1)?.observed_at ??
      walletPerfRow?.computed_at ??
      null;

    const originalWalletPerformance: OriginalWalletSummary = {
      source: input.trader.discovery_source ?? "manual",
      verifiedTransactions: traderEvents.length,
      windowLabel: walletPerfRow?.window_label ?? null,
      realizedPnlPct: walletPerfRow ? Number(walletPerfRow.realized_pnl_pct) : null,
      winRatePct: walletPerfRow ? Number(walletPerfRow.winrate_pct) : null,
      totalTradesReported: walletPerfRow ? Number(walletPerfRow.total_trades) : null,
      volumeSol: walletPerfRow ? Number(walletPerfRow.volume_sol) : null,
      averageHoldingTimeMs: null, // Only populated when reliably measured from matched on-chain pairs
      backfillCompleted,
      lastSyncedAt,
    };

    // 2. Simulated Copy Performance (strictly persisted PAPER trades)
    const paperAnalytics = computePaperPerformanceAnalytics(traderPositions, {
      timeframe: "ALL",
      nowMs,
    });
    const acceptedSignals = traderSignals.filter(
      (s) => s.decision === "approved" || s.decision === "executed_paper",
    ).length;
    const rejectedSignals = traderSignals.filter((s) => s.decision === "rejected").length;
    const totalSignals = acceptedSignals + rejectedSignals;
    const rejectionRatePct =
      totalSignals > 0 ? round((rejectedSignals / totalSignals) * 100, 2) : null;

    const simulatedCopyPerformance: SimulatedCopySummary = {
      executionMode: "PAPER",
      isSimulated: true,
      totalCopiedTrades: paperAnalytics.totalPaperTrades,
      closedCopiedTrades: paperAnalytics.closedPositionsCount,
      openCopiedPositions: paperAnalytics.openPositionsCount,
      winRatePct: paperAnalytics.winRatePct,
      profitFactor: paperAnalytics.profitFactor,
      realizedPnlSol: paperAnalytics.realizedPnlSol,
      unrealizedPnlSol: paperAnalytics.unrealizedPnlSol,
      averageProfitSol: paperAnalytics.averageProfitSol,
      averageLossSol: paperAnalytics.averageLossSol,
      maxDrawdownPct: paperAnalytics.maxDrawdownPct,
      averageHoldingTimeMs: paperAnalytics.averageHoldingTimeMs,
      acceptedSignals,
      rejectedSignals,
      rejectionRatePct,
    };

    // 3. Data Quality & Confidence Assessment (never assume complete history)
    const sampleSize = Math.max(
      traderEvents.length,
      paperAnalytics.closedPositionsCount,
      walletPerfRow ? Number(walletPerfRow.total_trades) : 0,
    );

    const warnings: string[] = [];
    const isIncompleteHistory = !backfillCompleted || traderEvents.length < this.config.minSampleSize;
    if (!backfillCompleted) {
      warnings.push(
        "Wallet backfill incomplete — detected transactions do not represent the wallet's full trading history.",
      );
    }

    let isStale = false;
    if (!lastSyncedAt) {
      isStale = true;
      warnings.push("No verified sync timestamp available; wallet data freshness is unknown.");
    } else {
      const ageHours = (nowMs - Date.parse(lastSyncedAt)) / (1000 * 60 * 60);
      if (Number.isFinite(ageHours) && ageHours > this.config.staleAfterHours) {
        isStale = true;
        warnings.push(
          `Wallet data is stale (${Math.round(ageHours)}h old, threshold ${this.config.staleAfterHours}h).`,
        );
      }
    }

    if (sampleSize < this.config.minSampleSize) {
      warnings.push(
        `Small sample size (${sampleSize} trades; minimum ${this.config.minSampleSize} required for reliable rating).`,
      );
    }

    // Liquidity coverage check (explicitly flag missing liquidity data rather than assuming safe)
    const uniqueMints = Array.from(
      new Set([
        ...traderEvents.map((e) => e.token_mint),
        ...traderPositions.map((p) => p.token_mint),
      ]),
    );
    const liqMap = input.tokenLiquidityByMint ?? {};
    const mintsWithLiquidity = uniqueMints.filter(
      (m) => typeof liqMap[m] === "number" && Number.isFinite(liqMap[m]),
    );
    const missingLiquidityCount = uniqueMints.length - mintsWithLiquidity.length;
    if (uniqueMints.length > 0 && missingLiquidityCount > 0) {
      warnings.push(
        `Liquidity data missing for ${missingLiquidityCount}/${uniqueMints.length} traded token(s); missing data is not assumed liquid.`,
      );
    }

    // Data sources attribution
    const dataSources = Array.from(
      new Set([
        input.trader.discovery_source ?? "manual",
        ...traderEvents.map((e) => e.source_adapter),
        ...(traderPositions.length > 0 ? ["supabase_paper_positions"] : []),
      ]),
    );

    // 4. Individual Metric Scores (only score measurable metrics; never invent missing ones)
    const metricScores: MetricScoreItem[] = [];
    const positiveFactors: string[] = [];
    const negativeFactors: string[] = [];

    // 4a. Profitability (historical wallet PnL % when available)
    if (originalWalletPerformance.realizedPnlPct !== null) {
      const pnl = originalWalletPerformance.realizedPnlPct;
      const score = round(clamp(50 + pnl * 0.4, 0, 100), 2);
      metricScores.push({
        key: "profitability",
        label: "Historical Wallet Profitability",
        score,
        weight: this.config.weights.profitability,
        measurable: true,
        detail: `On-chain ${originalWalletPerformance.windowLabel ?? "historical"} PnL: ${pnl >= 0 ? "+" : ""}${pnl.toFixed(1)}%`,
      });
      if (pnl >= 25) positiveFactors.push(`Strong historical wallet PnL (+${pnl.toFixed(1)}%)`);
      else if (pnl < 0) negativeFactors.push(`Negative historical wallet PnL (${pnl.toFixed(1)}%)`);
    } else {
      metricScores.push({
        key: "profitability",
        label: "Historical Wallet Profitability",
        score: null,
        weight: this.config.weights.profitability,
        measurable: false,
        detail: "N/A — no verified historical wallet PnL available (not treated as zero).",
      });
    }

    // 4b. Win Rate & Profit Factor (when reliably measurable)
    const measurableWinRate =
      simulatedCopyPerformance.closedCopiedTrades >= 3
        ? simulatedCopyPerformance.winRatePct
        : originalWalletPerformance.winRatePct;
    const measurablePf = simulatedCopyPerformance.profitFactor;
    if (measurableWinRate !== null || measurablePf !== null) {
      const wrScore = measurableWinRate !== null ? clamp(measurableWinRate, 0, 100) : null;
      const pfScore = measurablePf !== null ? clamp(measurablePf * 35, 0, 100) : null;
      const combined =
        wrScore !== null && pfScore !== null
          ? round(wrScore * 0.55 + pfScore * 0.45, 2)
          : round((wrScore ?? pfScore) as number, 2);
      metricScores.push({
        key: "winRateAndProfitFactor",
        label: "Win Rate & Profit Factor",
        score: combined,
        weight: this.config.weights.winRateAndProfitFactor,
        measurable: true,
        detail: `WR: ${measurableWinRate !== null ? `${measurableWinRate.toFixed(1)}%` : "N/A"} · PF: ${measurablePf !== null ? measurablePf.toFixed(2) : "N/A"}`,
      });
      if (combined >= 65) positiveFactors.push(`Solid win rate / profit factor (${combined}/100)`);
      else if (combined < 40) negativeFactors.push(`Weak win rate / profit factor (${combined}/100)`);
    } else {
      metricScores.push({
        key: "winRateAndProfitFactor",
        label: "Win Rate & Profit Factor",
        score: null,
        weight: this.config.weights.winRateAndProfitFactor,
        measurable: false,
        detail: "N/A — insufficient closed trades to reliably measure win rate or profit factor.",
      });
    }

    // 4c. Drawdown Control (from closed PAPER positions)
    if (simulatedCopyPerformance.maxDrawdownPct !== null) {
      const dd = simulatedCopyPerformance.maxDrawdownPct;
      const score = round(clamp(100 - dd * 2.5, 0, 100), 2);
      metricScores.push({
        key: "drawdownControl",
        label: "Drawdown Control (PAPER)",
        score,
        weight: this.config.weights.drawdownControl,
        measurable: true,
        detail: `Max paper drawdown: ${dd.toFixed(2)}%`,
      });
      if (dd <= 8) positiveFactors.push(`Controlled paper drawdown (${dd.toFixed(1)}%)`);
      else if (dd >= 20) negativeFactors.push(`Elevated paper drawdown (${dd.toFixed(1)}%)`);
    } else {
      metricScores.push({
        key: "drawdownControl",
        label: "Drawdown Control (PAPER)",
        score: null,
        weight: this.config.weights.drawdownControl,
        measurable: false,
        detail: "N/A — requires closed paper positions to measure drawdown.",
      });
    }

    // 4d. Trading Consistency & Holding Time stability
    const closedSorted = traderPositions
      .filter((p) => p.status === "closed")
      .sort((a, b) => (a.closed_at ?? a.opened_at).localeCompare(b.closed_at ?? b.opened_at));

    if (closedSorted.length >= 3) {
      const returns = closedSorted.map((p) => {
        const basis = Math.max(0.0001, Number(p.initial_size_sol ?? p.size_sol ?? 1));
        return (Number(p.realized_pnl_sol ?? 0) / basis) * 100;
      });
      const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
      const variance =
        returns.reduce((s, r) => s + Math.pow(r - mean, 2), 0) / returns.length;
      const stdDev = Math.sqrt(variance);
      // Lower volatility around positive mean -> higher consistency
      const score = round(clamp(90 - stdDev * 1.2 + (mean > 0 ? 10 : -10), 0, 100), 2);
      metricScores.push({
        key: "consistency",
        label: "Return Consistency",
        score,
        weight: this.config.weights.consistency,
        measurable: true,
        detail: `Closed return std-dev: ${stdDev.toFixed(1)}% across ${closedSorted.length} closed trades`,
      });
      if (score >= 65) positiveFactors.push("Consistent return distribution across closed trades");
      else if (score < 40) negativeFactors.push("Erratic / volatile return distribution");
    } else {
      metricScores.push({
        key: "consistency",
        label: "Return Consistency",
        score: null,
        weight: this.config.weights.consistency,
        measurable: false,
        detail: "N/A — requires at least 3 closed paper trades to measure consistency.",
      });
    }

    // 4e. Recent Performance (last 3–5 closed trades vs earlier baseline)
    let performanceTrend: PerformanceTrend = "INSUFFICIENT_DATA";
    if (closedSorted.length >= 4) {
      const splitIdx = Math.floor(closedSorted.length / 2);
      const earlier = closedSorted.slice(0, splitIdx);
      const recent = closedSorted.slice(splitIdx);
      const avgEarlier =
        earlier.reduce((s, p) => s + Number(p.realized_pnl_sol ?? 0), 0) / earlier.length;
      const avgRecent =
        recent.reduce((s, p) => s + Number(p.realized_pnl_sol ?? 0), 0) / recent.length;
      const delta = avgRecent - avgEarlier;
      if (delta > 0.05) performanceTrend = "IMPROVING";
      else if (delta < -0.05) performanceTrend = "DECLINING";
      else performanceTrend = "STABLE";

      const score = round(clamp(55 + avgRecent * 45 + delta * 25, 0, 100), 2);
      metricScores.push({
        key: "recentPerformance",
        label: "Recent Performance Trend",
        score,
        weight: this.config.weights.recentPerformance,
        measurable: true,
        detail: `Recent avg PnL: ${avgRecent >= 0 ? "+" : ""}${avgRecent.toFixed(3)} SOL vs prior ${avgEarlier >= 0 ? "+" : ""}${avgEarlier.toFixed(3)} SOL (${performanceTrend})`,
      });
      if (performanceTrend === "DECLINING") {
        negativeFactors.push("Recent paper performance is declining relative to earlier baseline");
      } else if (performanceTrend === "IMPROVING") {
        positiveFactors.push("Recent paper performance is improving");
      }
    } else {
      metricScores.push({
        key: "recentPerformance",
        label: "Recent Performance Trend",
        score: null,
        weight: this.config.weights.recentPerformance,
        measurable: false,
        detail: "N/A — requires at least 4 closed trades to compare recent vs earlier performance.",
      });
    }

    // 4f. Token Liquidity & Signal Rejection Quality
    const hasLiqInfo = mintsWithLiquidity.length > 0;
    const hasSignalInfo = totalSignals > 0;
    if (hasLiqInfo || hasSignalInfo) {
      let liqComponent = 70;
      if (hasLiqInfo) {
        const illiquidCount = mintsWithLiquidity.filter((m) => (liqMap[m] as number) < 25).length;
        const illiquidRatio = illiquidCount / mintsWithLiquidity.length;
        liqComponent = clamp(100 - illiquidRatio * 100, 0, 100);
        if (illiquidRatio >= 0.4) {
          negativeFactors.push(
            `High exposure to low-liquidity tokens (${illiquidCount}/${mintsWithLiquidity.length} below 25 SOL)`,
          );
        }
      }
      const rejComponent =
        rejectionRatePct !== null ? clamp(100 - rejectionRatePct * 1.25, 0, 100) : 70;
      const score = round(
        hasLiqInfo && hasSignalInfo
          ? liqComponent * 0.5 + rejComponent * 0.5
          : hasLiqInfo
            ? liqComponent
            : rejComponent,
        2,
      );
      metricScores.push({
        key: "riskAndLiquidityQuality",
        label: "Token Liquidity & Signal Quality",
        score,
        weight: this.config.weights.riskAndLiquidityQuality,
        measurable: true,
        detail: `Rejection rate: ${rejectionRatePct !== null ? `${rejectionRatePct}%` : "N/A"} · Liquidity known: ${mintsWithLiquidity.length}/${uniqueMints.length}`,
      });
      if (rejectionRatePct !== null && rejectionRatePct >= 40) {
        negativeFactors.push(`Frequent rejected copy signals (${rejectionRatePct}%)`);
      } else if (score >= 75) {
        positiveFactors.push("Clean signal quality and healthy token liquidity");
      }
    } else {
      metricScores.push({
        key: "riskAndLiquidityQuality",
        label: "Token Liquidity & Signal Quality",
        score: null,
        weight: this.config.weights.riskAndLiquidityQuality,
        measurable: false,
        detail: "N/A — no signal rejection or token liquidity telemetry recorded yet.",
      });
    }

    // 4g. Favelo Bot Simulated Copy Performance (PAPER)
    if (simulatedCopyPerformance.closedCopiedTrades >= 1) {
      const totalBasis = closedSorted.reduce(
        (s, p) => s + Math.max(0.0001, Number(p.initial_size_sol ?? p.size_sol ?? 1)),
        0,
      );
      const roiPct = totalBasis > 0 ? (simulatedCopyPerformance.realizedPnlSol / totalBasis) * 100 : 0;
      const score = round(clamp(50 + roiPct * 0.8, 0, 100), 2);
      metricScores.push({
        key: "copiedPaperPerformance",
        label: "Copied PAPER Performance",
        score,
        weight: this.config.weights.copiedPaperPerformance,
        measurable: true,
        detail: `Realized PAPER PnL: ${simulatedCopyPerformance.realizedPnlSol >= 0 ? "+" : ""}${simulatedCopyPerformance.realizedPnlSol.toFixed(4)} SOL (${roiPct >= 0 ? "+" : ""}${roiPct.toFixed(1)}% ROI)`,
      });
      if (roiPct >= 10) positiveFactors.push(`Positive simulated PAPER copy ROI (+${roiPct.toFixed(1)}%)`);
      else if (roiPct <= -10) negativeFactors.push(`Negative simulated PAPER copy ROI (${roiPct.toFixed(1)}%)`);
    } else {
      metricScores.push({
        key: "copiedPaperPerformance",
        label: "Copied PAPER Performance",
        score: null,
        weight: this.config.weights.copiedPaperPerformance,
        measurable: false,
        detail: "N/A — no closed simulated PAPER copy trades yet.",
      });
    }

    // 5. Coverage, Confidence, and Small-Sample Penalty
    const measurableCount = metricScores.filter((m) => m.measurable).length;
    const dataCoveragePct = round((measurableCount / metricScores.length) * 100, 2);

    const sampleRatio = clamp(sampleSize / this.config.highConfidenceSampleSize, 0, 1);
    const smallSamplePenalty =
      sampleSize < this.config.highConfidenceSampleSize
        ? round((1 - sampleRatio) * this.config.maxSmallSamplePenalty, 2)
        : 0;

    let confidenceScore =
      sampleRatio * 55 +
      (dataCoveragePct / 100) * 30 +
      (backfillCompleted ? 10 : 0) +
      (isStale ? 0 : 5);
    if (missingLiquidityCount > 0 && uniqueMints.length > 0) {
      confidenceScore -= 5;
    }
    confidenceScore = round(clamp(confidenceScore, 0, 100), 2);

    const confidenceLevel: ConfidenceLevel =
      sampleSize >= this.config.highConfidenceSampleSize &&
      dataCoveragePct >= 70 &&
      backfillCompleted &&
      !isStale
        ? "HIGH"
        : sampleSize >= this.config.minSampleSize && dataCoveragePct >= 40 && !isStale
          ? "MEDIUM"
          : "LOW";

    // Weighted average over MEASURABLE metrics only (missing metrics are never treated as 0)
    const measurableMetrics = metricScores.filter((m) => m.measurable && m.score !== null);
    const totalMeasuredWeight = measurableMetrics.reduce((s, m) => s + m.weight, 0);
    const rawWeightedScore =
      totalMeasuredWeight > 0
        ? round(
            measurableMetrics.reduce((s, m) => s + (m.score as number) * m.weight, 0) /
              totalMeasuredWeight,
            2,
          )
        : 0;

    const overallScore =
      measurableMetrics.length > 0
        ? round(clamp(rawWeightedScore - smallSamplePenalty, 0, 100), 2)
        : 0;

    // 6. Risk Classification & Ranking Category
    const ddMetric = simulatedCopyPerformance.maxDrawdownPct;
    const isHighRisk =
      (ddMetric !== null && ddMetric >= 22) ||
      (rejectionRatePct !== null && rejectionRatePct >= 45) ||
      negativeFactors.some((f) => f.includes("low-liquidity"));

    const riskClassification: TraderScoreBreakdown["riskClassification"] =
      measurableMetrics.length === 0 || sampleSize < 3
        ? "UNKNOWN"
        : isHighRisk
          ? "HIGH"
          : overallScore >= 65 && (ddMetric === null || ddMetric <= 12)
            ? "LOW"
            : "MODERATE";

    let rankingCategory: TraderRankingCategory;
    if (input.copyConfig?.isPaused) {
      rankingCategory = "Temporarily Suspended";
    } else if (sampleSize < this.config.minSampleSize || dataCoveragePct < 30) {
      rankingCategory = "Insufficient Data";
    } else if (isHighRisk) {
      rankingCategory = "High Risk";
    } else if (performanceTrend === "DECLINING" && overallScore < 60) {
      rankingCategory = "Declining Performance";
    } else if (overallScore >= 72 && confidenceLevel !== "LOW") {
      rankingCategory = "Top Performing";
    } else if (overallScore >= 55) {
      rankingCategory = "Consistent";
    } else {
      rankingCategory = "Declining Performance";
    }

    const dataQuality: DataQualityAssessment = {
      sampleSize,
      verifiedTransactionsCount: traderEvents.length,
      closedPaperTradesCount: simulatedCopyPerformance.closedCopiedTrades,
      dataCoveragePct,
      confidenceLevel,
      confidenceScore,
      smallSamplePenalty,
      isIncompleteHistory,
      isStale,
      dataSources,
      lastDataTimestamp: lastSyncedAt,
      warnings,
    };

    return {
      traderId: input.trader.id,
      traderName: input.trader.display_name,
      walletAddresses: Array.from(walletAddrs),
      configVersion: this.config.version,
      overallScore,
      rawWeightedScore,
      metricScores,
      positiveFactors,
      negativeFactors,
      dataQuality,
      originalWalletPerformance,
      simulatedCopyPerformance,
      performanceTrend,
      rankingCategory,
      riskClassification,
      updatedAt: nowIso,
    };
  }
}

/**
 * Detects meaningful performance deteriorations & risk shifts without overreacting
 * to a single losing trade.
 */
export function detectPerformanceChanges(
  score: TraderScoreBreakdown,
  input: {
    closedPositions: BotPositionRow[];
    events: TraderEventRow[];
    tokenLiquidityByMint?: Record<string, number | null>;
    nowMs?: number;
  },
): PerformanceChangeWarning[] {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const warnings: PerformanceChangeWarning[] = [];
  let seq = 0;
  const push = (
    alertType: PerformanceChangeWarning["alertType"],
    severity: PerformanceChangeWarning["severity"],
    title: string,
    explanation: string,
    metricsSnapshot: Record<string, number | string | null>,
  ) => {
    seq += 1;
    warnings.push({
      id: `pca_${score.traderId}_${alertType}_${seq}`,
      traderId: score.traderId,
      traderName: score.traderName,
      alertType,
      severity,
      title,
      explanation,
      metricsSnapshot,
      detectedAt: nowIso,
    });
  };

  const closedSorted = [...input.closedPositions]
    .filter((p) => p.status === "closed")
    .sort((a, b) => (a.closed_at ?? a.opened_at).localeCompare(b.closed_at ?? b.opened_at));

  // 1. Sudden increase in losses (requires >= 3 consecutive losses — NEVER triggers on 1 losing trade)
  let trailingLosses = 0;
  for (let i = closedSorted.length - 1; i >= 0; i--) {
    if (Number(closedSorted[i].realized_pnl_sol ?? 0) < 0) trailingLosses += 1;
    else break;
  }
  if (trailingLosses >= 3) {
    push(
      "loss_streak_increase",
      trailingLosses >= 5 ? "critical" : "warn",
      `${score.traderName}: ${trailingLosses} consecutive closed paper losses`,
      `Detected a sustained streak of ${trailingLosses} losing closed PAPER positions (single losses are ignored).`,
      { trailingLosses, closedTrades: closedSorted.length },
    );
  }

  // 2. Significant increase in drawdown (>= 18%)
  const dd = score.simulatedCopyPerformance.maxDrawdownPct;
  if (dd !== null && dd >= 18) {
    push(
      "drawdown_spike",
      dd >= 30 ? "critical" : "warn",
      `${score.traderName}: Elevated paper drawdown (${dd.toFixed(1)}%)`,
      `Simulated copy drawdown reached ${dd.toFixed(1)}%, exceeding the 18% monitoring threshold.`,
      { maxDrawdownPct: dd },
    );
  }

  // 3. Declining profitability across >= 4 closed trades
  if (score.performanceTrend === "DECLINING" && closedSorted.length >= 4) {
    push(
      "declining_profitability",
      "warn",
      `${score.traderName}: Declining recent profitability`,
      "Recent half of closed PAPER trades underperformed the earlier baseline.",
      {
        closedTrades: closedSorted.length,
        realizedPaperPnlSol: score.simulatedCopyPerformance.realizedPnlSol,
      },
    );
  }

  // 4. Unusually frequent trading (> 25 events within 24h)
  const nowMs = input.nowMs ?? Date.now();
  const last24hEvents = input.events.filter((e) => {
    const t = Date.parse(e.observed_at);
    return !Number.isNaN(t) && nowMs - t <= 24 * 60 * 60 * 1000;
  });
  if (last24hEvents.length >= 25) {
    push(
      "excessive_frequency",
      "warn",
      `${score.traderName}: Unusually high trading frequency (${last24hEvents.length} txs/24h)`,
      "High transaction cadence can increase simulated slippage and fee drag.",
      { eventsLast24h: last24hEvents.length },
    );
  }

  // 5. Increasing exposure to risky or illiquid tokens
  const liqMap = input.tokenLiquidityByMint ?? {};
  const knownLiqEvents = input.events.filter(
    (e) => typeof liqMap[e.token_mint] === "number" && Number.isFinite(liqMap[e.token_mint]),
  );
  const illiquidEvents = knownLiqEvents.filter((e) => (liqMap[e.token_mint] as number) < 25);
  if (knownLiqEvents.length >= 3 && illiquidEvents.length / knownLiqEvents.length >= 0.4) {
    push(
      "illiquid_token_exposure",
      "warn",
      `${score.traderName}: High illiquid token exposure`,
      `${illiquidEvents.length} of ${knownLiqEvents.length} evaluated events targeted tokens under 25 SOL liquidity.`,
      { illiquidEvents: illiquidEvents.length, evaluatedEvents: knownLiqEvents.length },
    );
  }

  // 6. Repeated rejected copy signals (>= 3 rejected & >= 40% rejection rate)
  const rej = score.simulatedCopyPerformance.rejectedSignals;
  const rejPct = score.simulatedCopyPerformance.rejectionRatePct;
  if (rej >= 3 && rejPct !== null && rejPct >= 40) {
    push(
      "repeated_rejections",
      "warn",
      `${score.traderName}: Repeated rejected copy signals (${rejPct}%)`,
      `${rej} copy signals were rejected by Risk / Liquidity / Slippage filters.`,
      { rejectedSignals: rej, rejectionRatePct: rejPct },
    );
  }

  // 7. Stale wallet data
  if (score.dataQuality.isStale) {
    push(
      "stale_data",
      "info",
      `${score.traderName}: Stale or missing wallet sync data`,
      "Wallet activity has not been freshly synced within the configured freshness window.",
      { lastDataTimestamp: score.dataQuality.lastDataTimestamp },
    );
  }

  return warnings;
}

/**
 * Ranks monitored traders using explainable composite scores and confidence,
 * recording category change reasons when prior categories are supplied.
 */
export function rankMonitoredTraders(
  scores: TraderScoreBreakdown[],
  options: {
    previousCategoriesByTraderId?: Record<string, TraderRankingCategory>;
    warningsByTraderId?: Record<string, PerformanceChangeWarning[]>;
  } = {},
): RankedTraderEntry[] {
  const categoryPriority: Record<TraderRankingCategory, number> = {
    "Top Performing": 6,
    Consistent: 5,
    "Declining Performance": 4,
    "High Risk": 3,
    "Insufficient Data": 2,
    "Temporarily Suspended": 1,
  };

  const sorted = [...scores].sort((a, b) => {
    const catDiff = categoryPriority[b.rankingCategory] - categoryPriority[a.rankingCategory];
    if (catDiff !== 0) return catDiff;
    if (b.overallScore !== a.overallScore) return b.overallScore - a.overallScore;
    return b.dataQuality.confidenceScore - a.dataQuality.confidenceScore;
  });

  return sorted.map((score, idx) => {
    const prevCat = options.previousCategoriesByTraderId?.[score.traderId] ?? null;
    let rankingChangeReason: string | null = null;
    if (prevCat && prevCat !== score.rankingCategory) {
      rankingChangeReason = `Moved from "${prevCat}" to "${score.rankingCategory}" (score ${score.overallScore}/100, confidence ${score.dataQuality.confidenceLevel}).`;
    }
    return {
      rank: idx + 1,
      traderId: score.traderId,
      traderName: score.traderName,
      score,
      previousCategory: prevCat,
      rankingChangeReason,
      warnings: options.warningsByTraderId?.[score.traderId] ?? [],
    };
  });
}
