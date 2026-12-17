export { computePaperAllocationPlan, type AllocationOptimizerInput } from "./allocation";
export {
  createDefaultTraderCopyConfig,
  pauseTraderCopying,
  resolveEffectiveTraderLimits,
  resumeTraderCopyingManually,
  setTraderCopyEnabledExplicitly,
} from "./copyConfig";
export {
  DEFAULT_SCORING_CONFIG,
  DEFAULT_SCORING_WEIGHTS,
  TraderScoringEngine,
  detectPerformanceChanges,
  rankMonitoredTraders,
  type TraderEvaluationInput,
} from "./scoring";
export { runChronologicalStrategyValidation } from "./validation";
export type {
  AllocationRecommendationItem,
  ConfidenceLevel,
  DataQualityAssessment,
  EffectiveTraderCopyLimits,
  HistoricalPaperTradeSample,
  MetricScoreItem,
  OriginalWalletSummary,
  PaperAllocationPlan,
  PerformanceAlertType,
  PerformanceChangeWarning,
  PerformanceTrend,
  RankedTraderEntry,
  ScoringWeights,
  SimulatedCopySummary,
  StrategyValidationMetrics,
  StrategyValidationReport,
  TraderCopyConfig,
  TraderRankingCategory,
  TraderScoreBreakdown,
  TraderScoringConfig,
} from "./types";
