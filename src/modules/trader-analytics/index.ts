/**
 * Trader Performance Analytics & Explainable Scoring / Ranking Engine (Phase 2).
 *
 * Non-negotiable analytical rules:
 * - Strictly separates REALIZED PnL from UNREALIZED PnL.
 * - Never presents incomplete, missing, or estimated metrics as verified results.
 * - Marks metrics `null` (unavailable) when source data is insufficient.
 * - Never classifies a trader as verified profitable from a tiny trade sample.
 * - Explains every score with human-readable reasoning.
 */

export interface AnalyzedClosedTrade {
  realizedPnlSol: number;
  holdingDurationMinutes: number | null;
  closedAt: string;
}

export interface AnalyzedOpenPosition {
  sizeSol: number;
  /** Must be null unless reliable live/verified price data is available. */
  unrealizedPnlSol: number | null;
}

export interface TraderAnalyticsInput {
  closedTrades: AnalyzedClosedTrade[];
  openPositions?: AnalyzedOpenPosition[];
  /** Ratio of trades with complete verified source data (0–100). */
  dataCoveragePct: number | null;
  /** Observation window in days used for trade frequency calculation. */
  observationWindowDays: number | null;
  lastUpdatedAt: string | null;
}

export interface TraderPerformanceMetrics {
  realizedPnlSol: number | null;
  unrealizedPnlSol: number | null;
  winRatePct: number | null;
  profitFactor: number | null;
  avgWinningTradeSol: number | null;
  avgLosingTradeSol: number | null;
  maxDrawdownPct: number | null;
  avgHoldingDurationMinutes: number | null;
  tradesPerDay: number | null;
  totalAnalyzedTrades: number;
  dataCoveragePct: number | null;
  lastUpdatedAt: string | null;
  hasReliableUnrealizedData: boolean;
}

export type TraderClassification =
  | "verified_strong"
  | "promising_watch"
  | "high_risk"
  | "insufficient_sample";

export interface ScoringConfig {
  minTradesForClassification: number;
  minDataCoveragePct: number;
  maxAcceptableDrawdownPct: number;
  weights: {
    profitability: number;
    consistency: number;
    drawdown: number;
    frequency: number;
    sampleSize: number;
    dataCoverage: number;
  };
}

export const DEFAULT_SCORING_CONFIG: ScoringConfig = Object.freeze({
  minTradesForClassification: 20,
  minDataCoveragePct: 60,
  maxAcceptableDrawdownPct: 35,
  weights: {
    profitability: 0.25,
    consistency: 0.2,
    drawdown: 0.2,
    frequency: 0.1,
    sampleSize: 0.15,
    dataCoverage: 0.1,
  },
});

export interface TraderScoreResult {
  score: number; // 0..100
  classification: TraderClassification;
  explanations: string[];
  breakdown: {
    profitability: number;
    consistency: number;
    drawdown: number;
    frequency: number;
    sampleSize: number;
    dataCoverage: number;
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function computeTraderPerformance(input: TraderAnalyticsInput): TraderPerformanceMetrics {
  const trades = [...input.closedTrades].sort(
    (a, b) => Date.parse(a.closedAt) - Date.parse(b.closedAt),
  );
  const totalAnalyzedTrades = trades.length;

  const openPositions = input.openPositions ?? [];
  const hasReliableUnrealizedData =
    openPositions.length > 0 && openPositions.every((p) => p.unrealizedPnlSol !== null);
  const unrealizedPnlSol = hasReliableUnrealizedData
    ? round2(openPositions.reduce((sum, p) => sum + (p.unrealizedPnlSol ?? 0), 0))
    : null;

  if (totalAnalyzedTrades === 0) {
    return {
      realizedPnlSol: null,
      unrealizedPnlSol,
      winRatePct: null,
      profitFactor: null,
      avgWinningTradeSol: null,
      avgLosingTradeSol: null,
      maxDrawdownPct: null,
      avgHoldingDurationMinutes: null,
      tradesPerDay: null,
      totalAnalyzedTrades: 0,
      dataCoveragePct: input.dataCoveragePct,
      lastUpdatedAt: input.lastUpdatedAt,
      hasReliableUnrealizedData,
    };
  }

  let realizedSum = 0;
  let grossProfit = 0;
  let grossLossAbs = 0;
  const wins: number[] = [];
  const losses: number[] = [];

  // Drawdown tracked on cumulative equity curve (base 100 SOL reference equity when equity starts at 0)
  let equity = 100;
  let peakEquity = 100;
  let maxDrawdownPct = 0;

  for (const t of trades) {
    realizedSum += t.realizedPnlSol;
    if (t.realizedPnlSol > 0) {
      wins.push(t.realizedPnlSol);
      grossProfit += t.realizedPnlSol;
    } else if (t.realizedPnlSol < 0) {
      losses.push(t.realizedPnlSol);
      grossLossAbs += Math.abs(t.realizedPnlSol);
    }

    equity += t.realizedPnlSol;
    if (equity > peakEquity) {
      peakEquity = equity;
    }
    if (peakEquity > 0) {
      const dd = ((peakEquity - equity) / peakEquity) * 100;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    }
  }

  const winRatePct = round2((wins.length / totalAnalyzedTrades) * 100);
  const avgWinningTradeSol =
    wins.length > 0 ? round2(wins.reduce((a, b) => a + b, 0) / wins.length) : null;
  const avgLosingTradeSol =
    losses.length > 0 ? round2(losses.reduce((a, b) => a + b, 0) / losses.length) : null;

  // Profit factor is only defined when there are both wins and losses
  const profitFactor =
    grossLossAbs > 0 ? round2(grossProfit / grossLossAbs) : null;

  const validHoldDurations = trades
    .map((t) => t.holdingDurationMinutes)
    .filter((d): d is number => d !== null && Number.isFinite(d) && d >= 0);

  const avgHoldingDurationMinutes =
    validHoldDurations.length > 0
      ? round2(validHoldDurations.reduce((a, b) => a + b, 0) / validHoldDurations.length)
      : null;

  const tradesPerDay =
    input.observationWindowDays !== null && input.observationWindowDays > 0
      ? round2(totalAnalyzedTrades / input.observationWindowDays)
      : null;

  return {
    realizedPnlSol: round2(realizedSum),
    unrealizedPnlSol,
    winRatePct,
    profitFactor,
    avgWinningTradeSol,
    avgLosingTradeSol,
    maxDrawdownPct: round2(maxDrawdownPct),
    avgHoldingDurationMinutes,
    tradesPerDay,
    totalAnalyzedTrades,
    dataCoveragePct: input.dataCoveragePct,
    lastUpdatedAt: input.lastUpdatedAt,
    hasReliableUnrealizedData,
  };
}

export function scoreTrader(
  metrics: TraderPerformanceMetrics,
  options: { walletVerified: boolean; config?: ScoringConfig },
): TraderScoreResult {
  const cfg = options.config ?? DEFAULT_SCORING_CONFIG;
  const explanations: string[] = [];

  // 1. Profitability sub-score (0..100)
  let profitability = 0;
  if (metrics.realizedPnlSol === null) {
    explanations.push("Realized PnL is unavailable; profitability scored 0.");
  } else if (metrics.realizedPnlSol > 0) {
    profitability = clamp(50 + metrics.realizedPnlSol * 2, 0, 100);
    if (metrics.profitFactor !== null && metrics.profitFactor >= 1.5) {
      profitability = clamp(profitability + 15, 0, 100);
    }
    explanations.push(
      `Positive realized PnL (+${metrics.realizedPnlSol.toFixed(2)} SOL${metrics.profitFactor !== null ? `, profit factor ${metrics.profitFactor.toFixed(2)}` : ""}).`,
    );
  } else {
    profitability = clamp(35 + metrics.realizedPnlSol * 2, 0, 35);
    explanations.push(`Negative or flat realized PnL (${metrics.realizedPnlSol.toFixed(2)} SOL).`);
  }

  // 2. Consistency sub-score (win rate)
  let consistency = 0;
  if (metrics.winRatePct !== null) {
    consistency = clamp((metrics.winRatePct - 30) * 1.8, 0, 100);
    explanations.push(`Win rate ${metrics.winRatePct.toFixed(1)}% across ${metrics.totalAnalyzedTrades} trades.`);
  } else {
    explanations.push("Win rate unavailable.");
  }

  // 3. Drawdown sub-score (lower drawdown is better)
  let drawdown = 0;
  if (metrics.maxDrawdownPct !== null) {
    drawdown = clamp(100 - metrics.maxDrawdownPct * 2.2, 0, 100);
    if (metrics.maxDrawdownPct > cfg.maxAcceptableDrawdownPct) {
      explanations.push(
        `Elevated max drawdown (${metrics.maxDrawdownPct.toFixed(1)}% exceeds ${cfg.maxAcceptableDrawdownPct}% guideline).`,
      );
    } else {
      explanations.push(`Controlled max drawdown (${metrics.maxDrawdownPct.toFixed(1)}%).`);
    }
  } else {
    explanations.push("Drawdown unavailable.");
  }

  // 4. Trade frequency sub-score (sweet spot 0.5–15 trades/day; extreme spam penalized)
  let frequency = 50;
  if (metrics.tradesPerDay === null) {
    frequency = 25;
    explanations.push("Trade frequency unavailable.");
  } else if (metrics.tradesPerDay >= 0.5 && metrics.tradesPerDay <= 15) {
    frequency = 85;
  } else if (metrics.tradesPerDay > 40) {
    frequency = 30;
    explanations.push(`Very high trade frequency (${metrics.tradesPerDay}/day) increases slippage risk.`);
  } else {
    frequency = 55;
  }

  // 5. Sample size sub-score
  const sampleSize = clamp((metrics.totalAnalyzedTrades / cfg.minTradesForClassification) * 100, 0, 100);
  const hasSufficientSample = metrics.totalAnalyzedTrades >= cfg.minTradesForClassification;
  if (!hasSufficientSample) {
    explanations.push(
      `Insufficient sample size (${metrics.totalAnalyzedTrades}/${cfg.minTradesForClassification} trades required): score capped and cannot be classified as verified profitable.`,
    );
  }

  // 6. Data coverage sub-score
  const dataCoverage =
    metrics.dataCoveragePct !== null ? clamp(metrics.dataCoveragePct, 0, 100) : 0;
  const hasSufficientCoverage =
    metrics.dataCoveragePct !== null && metrics.dataCoveragePct >= cfg.minDataCoveragePct;
  if (!hasSufficientCoverage) {
    explanations.push(
      `Low or missing data coverage (${metrics.dataCoveragePct !== null ? `${metrics.dataCoveragePct}%` : "unavailable"}; >=${cfg.minDataCoveragePct}% required).`,
    );
  }

  if (!options.walletVerified) {
    explanations.push("Wallet association is unverified (confidence penalty applied).");
  }

  const w = cfg.weights;
  let weightedScore =
    profitability * w.profitability +
    consistency * w.consistency +
    drawdown * w.drawdown +
    frequency * w.frequency +
    sampleSize * w.sampleSize +
    dataCoverage * w.dataCoverage;

  if (!options.walletVerified) {
    weightedScore *= 0.9;
  }

  // Hard cap when sample size or data coverage is insufficient
  if (!hasSufficientSample || !hasSufficientCoverage) {
    weightedScore = Math.min(weightedScore, 49);
  }

  const finalScore = Math.round(clamp(weightedScore, 0, 100));

  let classification: TraderClassification;
  if (!hasSufficientSample || !hasSufficientCoverage) {
    classification = "insufficient_sample";
  } else if (
    finalScore >= 72 &&
    (metrics.realizedPnlSol ?? 0) > 0 &&
    (metrics.maxDrawdownPct ?? 100) <= cfg.maxAcceptableDrawdownPct
  ) {
    classification = "verified_strong";
  } else if (finalScore >= 52 && (metrics.realizedPnlSol ?? 0) > 0) {
    classification = "promising_watch";
  } else {
    classification = "high_risk";
  }

  return {
    score: finalScore,
    classification,
    explanations,
    breakdown: {
      profitability: Math.round(profitability),
      consistency: Math.round(consistency),
      drawdown: Math.round(drawdown),
      frequency: Math.round(frequency),
      sampleSize: Math.round(sampleSize),
      dataCoverage: Math.round(dataCoverage),
    },
  };
}

export interface RankedTraderCandidate {
  traderId: string;
  displayName: string;
  metrics: TraderPerformanceMetrics;
  scoreResult: TraderScoreResult;
}

export function rankTraders(candidates: RankedTraderCandidate[]): RankedTraderCandidate[] {
  return [...candidates].sort((a, b) => {
    if (b.scoreResult.score !== a.scoreResult.score) {
      return b.scoreResult.score - a.scoreResult.score;
    }
    return b.metrics.totalAnalyzedTrades - a.metrics.totalAnalyzedTrades;
  });
}
