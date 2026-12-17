/**
 * Phase 7 — Deterministic Intelligent Paper Allocation Optimizer.
 *
 * Principles:
 * - Strictly PAPER TRADING ONLY, deterministic, explainable.
 * - Shows Suggested Allocation strictly separately from Actual Allocation.
 * - NEVER silently modifies existing trader settings or auto-activates traders.
 * - NEVER increases exposure merely because a trader recently made profits (risk-capped).
 * - NEVER exceeds configured global or individual risk limits.
 */

import type { RiskSettingsState } from "../../types/domain";
import type { BotPositionRow } from "../database";
import { resolveEffectiveTraderLimits } from "./copyConfig";
import type {
  AllocationRecommendationItem,
  PaperAllocationPlan,
  TraderCopyConfig,
  TraderScoreBreakdown,
} from "./types";

function round(v: number, decimals = 4): number {
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}

export interface AllocationOptimizerInput {
  scores: TraderScoreBreakdown[];
  copyConfigsByTraderId: Record<string, TraderCopyConfig | undefined>;
  openPositions: BotPositionRow[];
  totalPaperCapitalSol: number;
  globalRiskSettings: RiskSettingsState;
  /** Optional cap on total suggested portfolio deployment (default 80% to preserve reserve) */
  maxTotalPortfolioAllocationPct?: number;
  nowIso?: string;
}

/**
 * Computes a deterministic suggested simulated capital distribution across eligible traders.
 */
export function computePaperAllocationPlan(
  input: AllocationOptimizerInput,
): PaperAllocationPlan {
  const totalCapital = Math.max(0, input.totalPaperCapitalSol);
  const maxPortfolioPct = Math.max(10, Math.min(90, input.maxTotalPortfolioAllocationPct ?? 80));
  const nowIso = input.nowIso ?? new Date().toISOString();

  // Compute actual open paper exposure & open token mints per trader for overlap detection
  const actualSolByTrader = new Map<string, number>();
  const tokenMintsByTrader = new Map<string, Set<string>>();

  for (const pos of input.openPositions) {
    if (pos.status !== "open" || !pos.source_trader_id) continue;
    const prev = actualSolByTrader.get(pos.source_trader_id) ?? 0;
    actualSolByTrader.set(pos.source_trader_id, prev + Number(pos.size_sol ?? 0));
    const mints = tokenMintsByTrader.get(pos.source_trader_id) ?? new Set<string>();
    mints.add(pos.token_mint);
    tokenMintsByTrader.set(pos.source_trader_id, mints);
  }

  // Count how many traders hold each open token mint (for overlapping exposure penalty)
  const mintHolderCount = new Map<string, number>();
  for (const mints of tokenMintsByTrader.values()) {
    for (const m of mints) {
      mintHolderCount.set(m, (mintHolderCount.get(m) ?? 0) + 1);
    }
  }

  const constraintsApplied: string[] = [
    `Max total suggested PAPER deployment capped at ${maxPortfolioPct}% of simulated capital.`,
    `Global max exposure per trader (${input.globalRiskSettings.maxExposurePerTraderPct ?? 25}%) strictly enforced.`,
    "Suggestions never auto-enable copying or mutate user settings.",
  ];

  // Evaluate raw weight for eligible traders
  interface Candidate {
    score: TraderScoreBreakdown;
    config: TraderCopyConfig | undefined;
    effectiveCapPct: number;
    rawWeight: number;
    overlapPenaltyApplied: boolean;
    actualSol: number;
    actualPct: number;
  }

  const eligible: Candidate[] = [];
  const ineligibleItems: AllocationRecommendationItem[] = [];

  for (const s of input.scores) {
    const cfg = input.copyConfigsByTraderId[s.traderId];
    const effective = resolveEffectiveTraderLimits(cfg, input.globalRiskSettings);
    const actualSol = round(actualSolByTrader.get(s.traderId) ?? 0, 4);
    const actualPct = totalCapital > 0 ? round((actualSol / totalCapital) * 100, 2) : 0;

    let ineligibilityReason: string | null = null;
    if (cfg?.isPaused) {
      ineligibilityReason = "Trader copying is paused.";
    } else if (s.rankingCategory === "Insufficient Data" || s.dataQuality.confidenceLevel === "LOW") {
      ineligibilityReason = "Insufficient verified data / LOW confidence.";
    } else if (s.rankingCategory === "High Risk") {
      ineligibilityReason = "Classified as High Risk — excluded from positive allocation suggestions.";
    } else if (s.overallScore < 45) {
      ineligibilityReason = `Overall score (${s.overallScore}/100) below minimum eligibility threshold (45).`;
    }

    if (ineligibilityReason) {
      ineligibleItems.push({
        traderId: s.traderId,
        traderName: s.traderName,
        eligibleForSuggestion: false,
        ineligibilityReason,
        copyEnabled: Boolean(cfg?.copyEnabled),
        isPaused: Boolean(cfg?.isPaused),
        suggestedAllocationPct: 0,
        suggestedAllocationSol: 0,
        actualAllocationPct: actualPct,
        actualAllocationSol: actualSol,
        confidenceLevel: s.dataQuality.confidenceLevel,
        overallScore: s.overallScore,
        overlapPenaltyApplied: false,
        rationale: ineligibilityReason,
      });
      continue;
    }

    // Risk-adjusted deterministic weight:
    // Combines overall score, confidence factor, drawdown damping, consistency, and overlap penalty.
    // Explicitly does NOT boost weight for recent short-term profits.
    const confidenceFactor = s.dataQuality.confidenceLevel === "HIGH" ? 1.0 : 0.7;
    const dd = s.simulatedCopyPerformance.maxDrawdownPct ?? 10;
    const drawdownDamping = Math.max(0.35, 1 - dd / 50);
    const consistencyMetric = s.metricScores.find((m) => m.key === "consistency")?.score ?? 55;
    const consistencyFactor = 0.7 + (consistencyMetric / 100) * 0.3;

    const traderMints = tokenMintsByTrader.get(s.traderId);
    const hasOverlap =
      traderMints !== undefined &&
      Array.from(traderMints).some((m) => (mintHolderCount.get(m) ?? 0) > 1);
    const overlapFactor = hasOverlap ? 0.8 : 1.0;

    const rawWeight =
      (s.overallScore / 100) *
      confidenceFactor *
      drawdownDamping *
      consistencyFactor *
      overlapFactor;

    eligible.push({
      score: s,
      config: cfg,
      effectiveCapPct: effective.effectiveMaxExposurePct,
      rawWeight,
      overlapPenaltyApplied: hasOverlap,
      actualSol,
      actualPct,
    });
  }

  const totalRawWeight = eligible.reduce((sum, c) => sum + c.rawWeight, 0);

  // Distribute up to maxPortfolioPct while strictly respecting every trader's effectiveCapPct
  const eligibleItems: AllocationRecommendationItem[] = eligible.map((c) => {
    const uncappedPct =
      totalRawWeight > 0 ? (c.rawWeight / totalRawWeight) * maxPortfolioPct : 0;
    const suggestedPct = round(Math.min(uncappedPct, c.effectiveCapPct), 2);
    const suggestedSol = round((suggestedPct / 100) * totalCapital, 4);

    const parts: string[] = [
      `Score ${c.score.overallScore}/100 (${c.score.dataQuality.confidenceLevel} conf)`,
      `capped at ≤${c.effectiveCapPct}% limit`,
    ];
    if (c.overlapPenaltyApplied) parts.push("20% overlap discount applied");
    if (!c.config?.copyEnabled) parts.push("copy currently OFF (requires manual activation)");

    return {
      traderId: c.score.traderId,
      traderName: c.score.traderName,
      eligibleForSuggestion: true,
      ineligibilityReason: null,
      copyEnabled: Boolean(c.config?.copyEnabled),
      isPaused: Boolean(c.config?.isPaused),
      suggestedAllocationPct: suggestedPct,
      suggestedAllocationSol: suggestedSol,
      actualAllocationPct: c.actualPct,
      actualAllocationSol: c.actualSol,
      confidenceLevel: c.score.dataQuality.confidenceLevel,
      overallScore: c.score.overallScore,
      overlapPenaltyApplied: c.overlapPenaltyApplied,
      rationale: parts.join(" · "),
    };
  });

  const recommendations = [...eligibleItems, ...ineligibleItems].sort(
    (a, b) => b.suggestedAllocationPct - a.suggestedAllocationPct || b.overallScore - a.overallScore,
  );

  const totalSuggestedPct = round(
    recommendations.reduce((s, r) => s + r.suggestedAllocationPct, 0),
    2,
  );
  const totalSuggestedSol = round(
    recommendations.reduce((s, r) => s + r.suggestedAllocationSol, 0),
    4,
  );
  const totalActualSol = round(
    recommendations.reduce((s, r) => s + r.actualAllocationSol, 0),
    4,
  );
  const totalActualPct = totalCapital > 0 ? round((totalActualSol / totalCapital) * 100, 2) : 0;

  return {
    executionMode: "PAPER",
    isSimulated: true,
    totalPaperCapitalSol: round(totalCapital, 4),
    totalSuggestedSol,
    totalSuggestedPct,
    totalActualSol,
    totalActualPct,
    unallocatedReserveSol: round(Math.max(0, totalCapital - totalSuggestedSol), 4),
    recommendations,
    constraintsApplied,
    generatedAt: nowIso,
  };
}
