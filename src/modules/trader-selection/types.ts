/**
 * Phase 7 — Intelligent Trader Selection & Copy Optimization Types.
 * Strictly PAPER TRADING ONLY, deterministic, explainable, €0/month.
 */

export type ConfidenceLevel = "LOW" | "MEDIUM" | "HIGH";

export type TraderRankingCategory =
  | "Top Performing"
  | "Consistent"
  | "High Risk"
  | "Declining Performance"
  | "Insufficient Data"
  | "Temporarily Suspended";

export type PerformanceTrend = "IMPROVING" | "STABLE" | "DECLINING" | "INSUFFICIENT_DATA";

export type PerformanceAlertType =
  | "loss_streak_increase"
  | "drawdown_spike"
  | "declining_profitability"
  | "excessive_frequency"
  | "illiquid_token_exposure"
  | "repeated_rejections"
  | "stale_data"
  | "ranking_changed";

export interface ScoringWeights {
  /** Historical wallet profitability & copy performance */
  profitability: number;
  /** Win rate & profit factor when reliably measurable */
  winRateAndProfitFactor: number;
  /** Drawdown control (lower drawdown = higher score) */
  drawdownControl: number;
  /** Trading consistency & holding time stability */
  consistency: number;
  /** Recent momentum relative to historical baseline */
  recentPerformance: number;
  /** Token liquidity, verified tokens & low rejection rate */
  riskAndLiquidityQuality: number;
  /** Favelo Bot simulated PAPER copy performance */
  copiedPaperPerformance: number;
}

export interface TraderScoringConfig {
  version: string;
  weights: ScoringWeights;
  minSampleSize: number;
  highConfidenceSampleSize: number;
  staleAfterHours: number;
  /** Maximum penalty applied to overall score for small sample sizes (0–35) */
  maxSmallSamplePenalty: number;
}

export interface DataQualityAssessment {
  sampleSize: number;
  verifiedTransactionsCount: number;
  closedPaperTradesCount: number;
  dataCoveragePct: number;
  confidenceLevel: ConfidenceLevel;
  confidenceScore: number;
  smallSamplePenalty: number;
  isIncompleteHistory: boolean;
  isStale: boolean;
  dataSources: string[];
  lastDataTimestamp: string | null;
  warnings: string[];
}

export interface MetricScoreItem {
  key: keyof ScoringWeights;
  label: string;
  /** 0–100 score, or null if metric cannot be reliably measured from available data */
  score: number | null;
  weight: number;
  measurable: boolean;
  detail: string;
}

/**
 * Strictly separated Original Wallet (on-chain) summary.
 */
export interface OriginalWalletSummary {
  source: string;
  verifiedTransactions: number;
  windowLabel: string | null;
  realizedPnlPct: number | null;
  winRatePct: number | null;
  totalTradesReported: number | null;
  volumeSol: number | null;
  averageHoldingTimeMs: number | null;
  backfillCompleted: boolean;
  lastSyncedAt: string | null;
}

/**
 * Strictly separated Favelo Bot Simulated Copy (`PAPER`) summary.
 */
export interface SimulatedCopySummary {
  executionMode: "PAPER";
  isSimulated: true;
  totalCopiedTrades: number;
  closedCopiedTrades: number;
  openCopiedPositions: number;
  winRatePct: number | null;
  profitFactor: number | null;
  realizedPnlSol: number;
  unrealizedPnlSol: number;
  averageProfitSol: number | null;
  averageLossSol: number | null;
  maxDrawdownPct: number | null;
  averageHoldingTimeMs: number | null;
  acceptedSignals: number;
  rejectedSignals: number;
  rejectionRatePct: number | null;
}

export interface TraderScoreBreakdown {
  traderId: string;
  traderName: string;
  walletAddresses: string[];
  configVersion: string;
  overallScore: number;
  rawWeightedScore: number;
  metricScores: MetricScoreItem[];
  positiveFactors: string[];
  negativeFactors: string[];
  dataQuality: DataQualityAssessment;
  originalWalletPerformance: OriginalWalletSummary;
  simulatedCopyPerformance: SimulatedCopySummary;
  performanceTrend: PerformanceTrend;
  rankingCategory: TraderRankingCategory;
  riskClassification: "LOW" | "MODERATE" | "HIGH" | "UNKNOWN";
  updatedAt: string;
}

export interface PerformanceChangeWarning {
  id: string;
  traderId: string;
  traderName: string;
  alertType: PerformanceAlertType;
  severity: "info" | "warn" | "critical";
  title: string;
  explanation: string;
  metricsSnapshot: Record<string, number | string | null>;
  detectedAt: string;
}

export interface RankedTraderEntry {
  rank: number;
  traderId: string;
  traderName: string;
  score: TraderScoreBreakdown;
  previousCategory?: TraderRankingCategory | null;
  rankingChangeReason: string | null;
  warnings: PerformanceChangeWarning[];
}

export interface TraderCopyConfig {
  traderId: string;
  executionMode: "PAPER";
  /** MUST default to false — explicit user activation required */
  copyEnabled: boolean;
  isPaused: boolean;
  pauseReason: string | null;
  positionSizeMultiplier: number;
  maxExposurePct: number;
  maxOpenPositions: number;
  maxSlippageBps: number;
  minLiquiditySol: number;
  individualRiskLimitPct: number;
  activatedByUserAt: string | null;
  updatedAt: string;
}

export interface EffectiveTraderCopyLimits {
  traderId: string;
  canCopy: boolean;
  blockReason: string | null;
  effectivePositionSizeMultiplier: number;
  effectiveMaxExposurePct: number;
  effectiveMaxOpenPositions: number;
  effectiveMaxSlippageBps: number;
  effectiveMinLiquiditySol: number;
  effectiveRiskPerTradePct: number;
  clampedByGlobalLimits: string[];
}

export interface AllocationRecommendationItem {
  traderId: string;
  traderName: string;
  eligibleForSuggestion: boolean;
  ineligibilityReason: string | null;
  copyEnabled: boolean;
  isPaused: boolean;
  /** Suggested simulated capital allocation (strictly PAPER, never auto-applied) */
  suggestedAllocationPct: number;
  suggestedAllocationSol: number;
  /** Actual current open paper exposure for this trader */
  actualAllocationPct: number;
  actualAllocationSol: number;
  confidenceLevel: ConfidenceLevel;
  overallScore: number;
  overlapPenaltyApplied: boolean;
  rationale: string;
}

export interface PaperAllocationPlan {
  executionMode: "PAPER";
  isSimulated: true;
  totalPaperCapitalSol: number;
  totalSuggestedSol: number;
  totalSuggestedPct: number;
  totalActualSol: number;
  totalActualPct: number;
  unallocatedReserveSol: number;
  recommendations: AllocationRecommendationItem[];
  constraintsApplied: string[];
  generatedAt: string;
}

export interface HistoricalPaperTradeSample {
  id: string;
  traderId: string;
  tokenMint: string;
  openedAt: string;
  closedAt: string;
  sizeSol: number;
  grossReturnPct: number;
  feeSol: number;
  slippageBps: number;
  liquiditySol: number | null;
}

export interface StrategyValidationMetrics {
  tradesEvaluated: number;
  netReturnPct: number;
  winRatePct: number | null;
  maxDrawdownPct: number;
  riskAdjustedScore: number | null;
  totalFeesAndSlippageSol: number;
}

export interface StrategyValidationReport {
  executionMode: "PAPER";
  isSimulated: true;
  configVersion: string;
  lookAheadBiasFree: true;
  trainSampleSize: number;
  testSampleSize: number;
  dataCoveragePct: number;
  trainPeriod: { start: string | null; end: string | null };
  testPeriod: { start: string | null; end: string | null };
  optimizedTrain: StrategyValidationMetrics;
  optimizedTest: StrategyValidationMetrics;
  baselineTest: StrategyValidationMetrics;
  outperformancePct: number | null;
  overfittingRisk: "LOW" | "MODERATE" | "HIGH" | "INSUFFICIENT_DATA";
  overfittingNotes: string[];
  disclaimer: string;
  evaluatedAt: string;
}
