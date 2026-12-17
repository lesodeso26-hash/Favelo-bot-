/**
 * Phase 8 — End-to-End Pipeline Integration, Data Integrity, Token Intelligence,
 * Wallet Synchronization Coverage, and Paper-Trading Reconciliation Types.
 *
 * Strictly PAPER TRADING ONLY, deterministic, €0/month.
 */

import type { ConfidenceLevel } from "../trader-selection";

export type PipelineStageName =
  | "WALLET_VERIFICATION"
  | "ONCHAIN_VALIDATION"
  | "TOKEN_SAFETY"
  | "TRADER_ELIGIBILITY"
  | "COPY_AUTHORIZATION"
  | "RISK_CHECKS"
  | "PAPER_EXECUTION"
  | "PERSISTENCE"
  | "ANALYTICS_AND_MONITORING";

export type PipelineStageStatus = "PASSED" | "FAILED" | "SKIPPED";

export interface PipelineStageRecord {
  stage: PipelineStageName;
  status: PipelineStageStatus;
  detail: string;
  timestamp: string;
}

export type PipelineFinalStatus =
  | "COMPLETED_PAPER"
  | "REJECTED"
  | "SKIPPED_DUPLICATE"
  | "HALTED"
  | "FAILED_OUTAGE";

export interface DataProvenance {
  source: string;
  timestamp: string | null;
  verified: boolean;
}

export interface OnChainValidationResult {
  valid: boolean;
  reasons: string[];
  signatureValid: boolean;
  finalized: boolean;
  mintValid: boolean;
  balanceChangeConsistent: boolean;
  /** Execution price derived from the verified on-chain transaction itself */
  executionPriceSol: number | null;
  /** Separate current market price (never confused with tx execution price) */
  currentMarketPriceSol: number | null;
  provenance: {
    transaction: DataProvenance;
    executionPrice: DataProvenance;
    marketPrice: DataProvenance;
    liquidity: DataProvenance;
  };
}

export interface TokenIntelligenceInput {
  tokenMint: string;
  tokenSymbol: string | null;
  verifiedMint: boolean | null;
  liquiditySol: number | null;
  /** Optional prior liquidity snapshot to detect sudden liquidity pulls */
  previousLiquiditySol?: number | null;
  /** Token age in hours, when reliably verifiable */
  tokenAgeHours?: number | null;
  /** Top 10 holder concentration %, when reliably measurable */
  top10HoldersPct?: number | null;
  mintAuthorityRenounced?: boolean | null;
  freezeAuthorityRenounced?: boolean | null;
  scamFlagged?: boolean | null;
  metadataSupported?: boolean | null;
  /** Minimum liquidity threshold in SOL (global/individual clamped) */
  minLiquiditySol: number;
  /** Minimum verifiable token age in hours when enforced */
  minTokenAgeHours?: number;
  /** Maximum acceptable top-10 holder concentration % */
  maxTop10HoldersPct?: number;
  /** Maximum acceptable sudden liquidity drop % */
  maxLiquidityDropPct?: number;
  source?: string;
  observedAt?: string | null;
}

export interface TokenSafetyAssessment {
  allowed: boolean;
  /** Conservative classification — never claims a token is "safe" */
  verdict: "ELIGIBLE_WITH_CHECKS" | "REJECTED_INCOMPLETE_DATA" | "REJECTED_RISK";
  safetyDisclaimer: "NO_BLOCKING_RISK_DETECTED_NOT_GUARANTEED_SAFE" | "BLOCKED_BY_CONSERVATIVE_RULES";
  reasons: string[];
  warnings: string[];
  dataCompletenessPct: number;
  checkedAt: string;
}

export interface PipelineEventTrace {
  id: string;
  executionMode: "PAPER";
  isSimulated: true;
  /** Scoped to (walletAddress, txSignature) so distinct monitored wallets stay independent */
  idempotencyKey: string;
  walletAddress: string;
  txSignature: string;
  traderId: string | null;
  traderName: string | null;
  classification: "BUY" | "SELL" | "PARTIAL_SELL" | "UNKNOWN";
  finalStatus: PipelineFinalStatus;
  failedStage: PipelineStageName | null;
  rejectionReason: string | null;
  stages: PipelineStageRecord[];
  orderId: string | null;
  positionId: string | null;
  realizedPnlSol: number | null;
  processedAt: string;
}

export type WalletSyncState =
  | "SYNCED"
  | "PARTIAL_HISTORY"
  | "STALE"
  | "ERROR"
  | "NEVER_SYNCED";

export interface WalletSyncStatusReport {
  traderId: string;
  traderName: string;
  walletAddress: string;
  syncState: WalletSyncState;
  inFlight: boolean;
  backfillCompleted: boolean;
  lastSyncedAt: string | null;
  lastSignature: string | null;
  totalEventsIngested: number;
  consecutiveFailures: number;
  lastError: string | null;
  warnings: string[];
}

export interface ReconciliationFinding {
  id: string;
  severity: "warn" | "critical";
  category:
    | "ORPHAN_ORDER"
    | "DUPLICATE_EXECUTION"
    | "POSITION_STATE_MISMATCH"
    | "PARTIAL_EXIT_MISMATCH"
    | "PNL_ANALYTICS_MISMATCH"
    | "SAFETY_MODE_VIOLATION"
    | "UNLINKED_SIGNAL";
  entityId: string;
  message: string;
  details: Record<string, string | number | boolean | null>;
}

export interface PaperReconciliationReport {
  executionMode: "PAPER";
  status: "CONSISTENT" | "INCONSISTENCIES_DETECTED";
  checkedEventsCount: number;
  checkedSignalsCount: number;
  checkedOrdersCount: number;
  checkedPositionsCount: number;
  inconsistencyCount: number;
  findings: ReconciliationFinding[];
  summary: {
    openPositionsCount: number;
    closedPositionsCount: number;
    totalRealizedPnlSol: number;
    analyticsRealizedPnlSol: number;
    totalUnrealizedPnlSol: number;
    historicalRecordsMutated: false;
  };
  checkedAt: string;
}

export interface PipelineOperatorStatus {
  engineState: "READY" | "PROCESSING" | "STOPPED" | "OUTAGE_PAUSED";
  tradingMode: "PAPER_ONLY";
  lastSuccessfulCycleAt: string | null;
  totalProcessedEvents: number;
  completedPaperTrades: number;
  pendingEventsCount: number;
  rejectedEventsCount: number;
  duplicateEventsSkipped: number;
  outageBlockedCount: number;
  minTraderConfidenceRequired: ConfidenceLevel;
  walletSyncReports: WalletSyncStatusReport[];
  recentTraces: PipelineEventTrace[];
  lastReconciliation: PaperReconciliationReport | null;
}
