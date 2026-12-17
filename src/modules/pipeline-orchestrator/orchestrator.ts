/**
 * Phase 8 — Unified End-to-End Pipeline Orchestrator & Wallet Sync Coordinator.
 *
 * Connects all existing Favelo Bot modules into one traceable, idempotent,
 * PAPER-ONLY pipeline:
 *   Wallet Sync -> On-Chain Validation -> Token Safety -> Trader Eligibility
 *   -> Copy Authorization -> Global & Individual Risk Checks -> Paper Execution
 *   -> Persistence -> Analytics & Monitoring.
 */

import { assertPaperTradingOnly } from "../../config/runtime";
import type { RiskSettingsState } from "../../types/domain";
import {
  CopyTradingEngine,
  type CopyEngineActionRecord,
  type MonitoredTraderWallet,
} from "../copy-trading";
import type { WalletSyncCheckpointRow } from "../database";
import { DEFAULT_RISK_SETTINGS } from "../risk-management";
import type { NormalizedTraderActivityEvent } from "../trader-activity";
import {
  createDefaultTraderCopyConfig,
  resolveEffectiveTraderLimits,
  type ConfidenceLevel,
  type TraderCopyConfig,
  type TraderScoreBreakdown,
} from "../trader-selection";
import { validateOnChainEventData } from "./onChainValidation";
import { reconcilePaperTradingState, type PaperReconciliationInput } from "./reconciliation";
import { evaluateTokenSafety } from "./tokenIntelligence";
import type {
  PaperReconciliationReport,
  PipelineEventTrace,
  PipelineFinalStatus,
  PipelineOperatorStatus,
  PipelineStageName,
  PipelineStageRecord,
  TokenIntelligenceInput,
  WalletSyncState,
  WalletSyncStatusReport,
} from "./types";

const CONFIDENCE_RANK: Record<ConfidenceLevel, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
};

/**
 * Wallet-scoped idempotency key: two distinct monitored wallets interacting with
 * the same Solana transaction remain independently identifiable.
 */
export function buildWalletScopedIdempotencyKey(
  walletAddress: string,
  txSignature: string,
): string {
  return `p8:${walletAddress.trim()}:${txSignature.trim()}`;
}

export interface PipelineTokenMetadataProvider {
  getTokenIntelligence(
    mint: string,
    event: NormalizedTraderActivityEvent,
  ): Partial<TokenIntelligenceInput> | null;
}

export interface PipelinePersistenceHook {
  /** Returns `{ ok: true }` when persisted, or `{ ok: false, error }` on DB outage */
  persistExecution(params: {
    trace: PipelineEventTrace;
    action: CopyEngineActionRecord;
  }): Promise<{ ok: boolean; error?: string }>;
}

export interface PipelineOrchestratorOptions {
  copyEngine: CopyTradingEngine;
  riskSettings?: RiskSettingsState;
  minTraderConfidence?: ConfidenceLevel;
  maxEventsPerCycle?: number;
  staleCheckpointHours?: number;
  tokenMetadataProvider?: PipelineTokenMetadataProvider;
  persistenceHook?: PipelinePersistenceHook;
  nowFn?: () => number;
}

export class FaveloPipelineOrchestrator {
  private readonly copyEngine: CopyTradingEngine;
  private riskSettings: RiskSettingsState;
  private minTraderConfidence: ConfidenceLevel;
  private readonly maxEventsPerCycle: number;
  private readonly staleCheckpointHours: number;
  private readonly tokenMetadataProvider?: PipelineTokenMetadataProvider;
  private readonly persistenceHook?: PipelinePersistenceHook;
  private readonly nowFn: () => number;

  private monitoredWallets = new Map<string, MonitoredTraderWallet>();
  private traderScores = new Map<string, TraderScoreBreakdown>();
  private copyConfigs = new Map<string, TraderCopyConfig>();
  private checkpointsByWallet = new Map<string, WalletSyncCheckpointRow>();
  private inFlightWallets = new Set<string>();
  private completedIdempotencyKeys = new Set<string>();

  private globalStopped = false;
  private rpcOutageReason: string | null = null;
  private databaseOutageReason: string | null = null;
  private isProcessing = false;

  private lastSuccessfulCycleAt: string | null = null;
  private totalProcessedEvents = 0;
  private completedPaperTrades = 0;
  private pendingEventsCount = 0;
  private rejectedEventsCount = 0;
  private duplicateEventsSkipped = 0;
  private outageBlockedCount = 0;
  private recentTraces: PipelineEventTrace[] = [];
  private lastReconciliation: PaperReconciliationReport | null = null;
  private traceSeq = 0;

  constructor(options: PipelineOrchestratorOptions) {
    assertPaperTradingOnly();
    this.copyEngine = options.copyEngine;
    this.riskSettings = options.riskSettings ?? { ...DEFAULT_RISK_SETTINGS };
    this.minTraderConfidence = options.minTraderConfidence ?? "MEDIUM";
    this.maxEventsPerCycle = Math.max(1, Math.min(100, options.maxEventsPerCycle ?? 25));
    this.staleCheckpointHours = Math.max(1, options.staleCheckpointHours ?? 72);
    this.tokenMetadataProvider = options.tokenMetadataProvider;
    this.persistenceHook = options.persistenceHook;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public setRiskSettings(next: RiskSettingsState): void {
    this.riskSettings = { ...next };
    this.copyEngine.setRiskSettings(next);
  }

  public setMonitoredWallets(wallets: MonitoredTraderWallet[]): void {
    this.monitoredWallets.clear();
    for (const w of wallets) {
      if (w.walletAddress.trim()) {
        this.monitoredWallets.set(w.walletAddress.trim(), { ...w });
      }
    }
    this.copyEngine.setMonitoredWallets(wallets);
  }

  public setTraderScores(scores: TraderScoreBreakdown[]): void {
    this.traderScores.clear();
    for (const s of scores) {
      this.traderScores.set(s.traderId, s);
    }
  }

  public setTraderCopyConfigs(configs: TraderCopyConfig[]): void {
    this.copyConfigs.clear();
    for (const c of configs) {
      this.copyConfigs.set(c.traderId, c);
    }
    this.copyEngine.setTraderCopyConfigs(configs);
  }

  public setCheckpoints(checkpoints: WalletSyncCheckpointRow[]): void {
    this.checkpointsByWallet.clear();
    for (const cp of checkpoints) {
      this.checkpointsByWallet.set(cp.wallet_address.trim(), cp);
    }
  }

  /**
   * Hydrates previously completed wallet+tx idempotency keys after a restart
   * so recovery sweeps never create duplicate positions.
   */
  public hydrateCompletedIdempotencyKeys(keys: string[]): void {
    for (const k of keys) {
      if (k.trim()) this.completedIdempotencyKeys.add(k.trim());
    }
  }

  public setGlobalStop(stopped: boolean): void {
    this.globalStopped = stopped;
    this.copyEngine.setEmergencyStop(stopped);
  }

  /**
   * Manual resume clears the operator STOP flag ONLY — it NEVER bypasses
   * risk checks, provider outage guards, or per-trader copy authorization.
   */
  public manualResume(): { resumed: boolean; reason: string } {
    assertPaperTradingOnly();
    if (this.rpcOutageReason) {
      return {
        resumed: false,
        reason: `Cannot resume while Solana RPC outage is active: ${this.rpcOutageReason}`,
      };
    }
    if (this.databaseOutageReason) {
      return {
        resumed: false,
        reason: `Cannot resume while Database outage is active: ${this.databaseOutageReason}`,
      };
    }
    this.globalStopped = false;
    this.copyEngine.setEmergencyStop(false);
    return {
      resumed: true,
      reason: "Operator resumed PAPER pipeline; all risk and safety checks remain enforced.",
    };
  }

  public setProviderOutages(status: {
    rpcOutageReason?: string | null;
    databaseOutageReason?: string | null;
  }): void {
    if (status.rpcOutageReason !== undefined) {
      this.rpcOutageReason = status.rpcOutageReason;
    }
    if (status.databaseOutageReason !== undefined) {
      this.databaseOutageReason = status.databaseOutageReason;
    }
    const outageReason = this.rpcOutageReason ?? this.databaseOutageReason;
    this.copyEngine.setProviderHealth({
      solanaRpcHealthy: this.rpcOutageReason === null,
      marketDataHealthy: this.databaseOutageReason === null,
      outageReason,
    });
  }

  /**
   * Non-overlapping per-wallet sync guard.
   * Prevents concurrent sync jobs for the same wallet.
   */
  public async runGuardedWalletSync<T>(
    walletAddress: string,
    syncFn: () => Promise<T>,
  ): Promise<{ started: boolean; skippedReason?: string; result?: T }> {
    const key = walletAddress.trim();
    if (this.inFlightWallets.has(key)) {
      return {
        started: false,
        skippedReason: `Sync already in progress for wallet ${key} (overlapping sync prevented).`,
      };
    }
    this.inFlightWallets.add(key);
    try {
      const result = await syncFn();
      return { started: true, result };
    } finally {
      this.inFlightWallets.delete(key);
    }
  }

  /**
   * Evaluates per-wallet synchronization completeness, staleness, and warnings.
   */
  public getWalletSyncStatusReports(): WalletSyncStatusReport[] {
    const nowMs = this.nowFn();
    const reports: WalletSyncStatusReport[] = [];

    for (const wallet of this.monitoredWallets.values()) {
      const cp = this.checkpointsByWallet.get(wallet.walletAddress);
      const warnings: string[] = [];
      let syncState: WalletSyncState = "NEVER_SYNCED";

      if (!cp) {
        syncState = "NEVER_SYNCED";
        warnings.push(
          "No persisted sync checkpoint found — wallet transaction history has not been synced.",
        );
      } else {
        const lastMs = cp.last_synced_at ? Date.parse(cp.last_synced_at) : NaN;
        const ageHours = Number.isFinite(lastMs) ? (nowMs - lastMs) / (1000 * 60 * 60) : Infinity;

        if (cp.consecutive_failures > 0 || cp.last_error) {
          syncState = "ERROR";
          warnings.push(
            `Sync error (${cp.consecutive_failures} consecutive failures): ${cp.last_error ?? "Unknown RPC error"}`,
          );
        } else if (!Number.isFinite(ageHours) || ageHours > this.staleCheckpointHours) {
          syncState = "STALE";
          warnings.push(
            `Checkpoint is stale (${Number.isFinite(ageHours) ? `${Math.round(ageHours)}h` : "unknown age"}, threshold ${this.staleCheckpointHours}h).`,
          );
        } else if (!cp.backfill_completed) {
          syncState = "PARTIAL_HISTORY";
          warnings.push(
            "Historical backfill incomplete — visible transactions do not represent complete wallet history.",
          );
        } else {
          syncState = "SYNCED";
        }
      }

      reports.push({
        traderId: wallet.traderId,
        traderName: wallet.traderName,
        walletAddress: wallet.walletAddress,
        syncState,
        inFlight: this.inFlightWallets.has(wallet.walletAddress),
        backfillCompleted: Boolean(cp?.backfill_completed),
        lastSyncedAt: cp?.last_synced_at ?? null,
        lastSignature: cp?.last_signature ?? null,
        totalEventsIngested: cp?.total_events_ingested ?? 0,
        consecutiveFailures: cp?.consecutive_failures ?? 0,
        lastError: cp?.last_error ?? null,
        warnings,
      });
    }

    return reports;
  }

  /**
   * Processes a batch of finalized events in strict chronological order,
   * bounded by `maxEventsPerCycle` for Cloudflare Workers Free compatibility.
   */
  public async processBatch(
    events: NormalizedTraderActivityEvent[],
  ): Promise<PipelineEventTrace[]> {
    assertPaperTradingOnly();
    const sorted = [...events].sort((a, b) => {
      if (a.slot !== b.slot) return a.slot - b.slot;
      const ta = a.blockTimestamp ?? a.detectedAt;
      const tb = b.blockTimestamp ?? b.detectedAt;
      return ta.localeCompare(tb);
    });

    const bounded = sorted.slice(0, this.maxEventsPerCycle);
    this.pendingEventsCount = Math.max(0, sorted.length - bounded.length);
    this.isProcessing = true;

    const traces: PipelineEventTrace[] = [];
    try {
      for (const ev of bounded) {
        const trace = await this.processEvent(ev);
        traces.push(trace);
      }
      if (traces.length > 0) {
        this.lastSuccessfulCycleAt = new Date(this.nowFn()).toISOString();
      }
    } finally {
      this.isProcessing = false;
    }

    return traces;
  }

  /**
   * Runs one event through all 9 auditable pipeline stages.
   * NEVER reports `COMPLETED_PAPER` unless every required stage succeeded.
   */
  public async processEvent(
    event: NormalizedTraderActivityEvent,
  ): Promise<PipelineEventTrace> {
    assertPaperTradingOnly();
    const nowIso = new Date(this.nowFn()).toISOString();
    const walletAddress = event.walletAddress?.trim() ?? "";
    const txSignature = event.txSignature?.trim() ?? "";
    const idempotencyKey = buildWalletScopedIdempotencyKey(walletAddress, txSignature);
    const stages: PipelineStageRecord[] = [];

    const recordStage = (
      stage: PipelineStageName,
      status: PipelineStageRecord["status"],
      detail: string,
    ) => {
      stages.push({ stage, status, detail, timestamp: new Date(this.nowFn()).toISOString() });
    };

    const finalize = (
      finalStatus: PipelineFinalStatus,
      failedStage: PipelineStageName | null,
      rejectionReason: string | null,
      extras: {
        traderId?: string | null;
        traderName?: string | null;
        orderId?: string | null;
        positionId?: string | null;
        realizedPnlSol?: number | null;
      } = {},
    ): PipelineEventTrace => {
      this.traceSeq += 1;
      this.totalProcessedEvents += 1;
      if (finalStatus === "COMPLETED_PAPER") this.completedPaperTrades += 1;
      else if (finalStatus === "SKIPPED_DUPLICATE") this.duplicateEventsSkipped += 1;
      else if (finalStatus === "FAILED_OUTAGE") this.outageBlockedCount += 1;
      else this.rejectedEventsCount += 1;

      const trace: PipelineEventTrace = {
        id: `trace_${this.traceSeq}`,
        executionMode: "PAPER",
        isSimulated: true,
        idempotencyKey,
        walletAddress,
        txSignature,
        traderId: extras.traderId ?? event.traderId ?? null,
        traderName: extras.traderName ?? null,
        classification: event.classification,
        finalStatus,
        failedStage,
        rejectionReason,
        stages,
        orderId: extras.orderId ?? null,
        positionId: extras.positionId ?? null,
        realizedPnlSol: extras.realizedPnlSol ?? null,
        processedAt: nowIso,
      };
      this.recentTraces = [trace, ...this.recentTraces].slice(0, 100);
      return trace;
    };

    // 0. Duplicate check (wallet-scoped)
    if (this.completedIdempotencyKeys.has(idempotencyKey)) {
      recordStage(
        "WALLET_VERIFICATION",
        "SKIPPED",
        `Duplicate event skipped for idempotency key ${idempotencyKey}.`,
      );
      return finalize(
        "SKIPPED_DUPLICATE",
        null,
        `Duplicate wallet+transaction event skipped (${idempotencyKey}).`,
      );
    }

    // 0b. Global STOP & Provider Outage checks
    if (this.globalStopped) {
      recordStage("RISK_CHECKS", "FAILED", "Global Emergency STOP is active.");
      return finalize("HALTED", "RISK_CHECKS", "Global Emergency STOP is active.");
    }
    if (this.rpcOutageReason) {
      recordStage("ONCHAIN_VALIDATION", "FAILED", `Solana RPC outage: ${this.rpcOutageReason}`);
      return finalize("FAILED_OUTAGE", "ONCHAIN_VALIDATION", `Solana RPC outage: ${this.rpcOutageReason}`);
    }
    if (this.databaseOutageReason) {
      recordStage("PERSISTENCE", "FAILED", `Database outage: ${this.databaseOutageReason}`);
      return finalize("FAILED_OUTAGE", "PERSISTENCE", `Database outage: ${this.databaseOutageReason}`);
    }

    // Stage 1: Monitored Wallet Verification
    const monitored = this.monitoredWallets.get(walletAddress);
    if (!monitored || !monitored.active || !monitored.verified) {
      const reason = !monitored
        ? `Wallet ${walletAddress || "(empty)"} is not in monitored watchlist.`
        : !monitored.verified
          ? `Wallet ${walletAddress} is unverified.`
          : `Wallet ${walletAddress} is inactive.`;
      recordStage("WALLET_VERIFICATION", "FAILED", reason);
      return finalize("REJECTED", "WALLET_VERIFICATION", reason, {
        traderId: monitored?.traderId ?? null,
        traderName: monitored?.traderName ?? null,
      });
    }
    recordStage(
      "WALLET_VERIFICATION",
      "PASSED",
      `Verified monitored trader ${monitored.traderName} (${walletAddress}).`,
    );

    // Stage 2: Real On-Chain Data Validation
    const extraTokenInfo =
      event.tokenMint && this.tokenMetadataProvider
        ? this.tokenMetadataProvider.getTokenIntelligence(event.tokenMint, event)
        : null;

    const onChain = validateOnChainEventData(event, {
      liquiditySol: extraTokenInfo?.liquiditySol ?? undefined,
      requireMarketDataForBuy: true,
    });
    if (!onChain.valid) {
      const reason = onChain.reasons.join(" ");
      recordStage("ONCHAIN_VALIDATION", "FAILED", reason);
      return finalize("REJECTED", "ONCHAIN_VALIDATION", reason, {
        traderId: monitored.traderId,
        traderName: monitored.traderName,
      });
    }
    recordStage(
      "ONCHAIN_VALIDATION",
      "PASSED",
      `Finalized tx verified; derived execution price=${onChain.executionPriceSol} SOL.`,
    );

    // Stage 3: Token Intelligence & Safety (strict on BUY; mint-only check on SELL/PARTIAL_SELL so exits are never trapped)
    const traderCfg =
      this.copyConfigs.get(monitored.traderId) ??
      createDefaultTraderCopyConfig(monitored.traderId, nowIso);
    const effectiveLimits = resolveEffectiveTraderLimits(traderCfg, this.riskSettings);

    if (event.classification === "BUY") {
      const meta = event.providerMetadata ?? {};
      const tokenCheck = evaluateTokenSafety(
        {
          tokenMint: event.tokenMint ?? "",
          tokenSymbol: event.tokenSymbol ?? null,
          verifiedMint:
            extraTokenInfo?.verifiedMint ??
            (typeof meta.tokenVerified === "boolean" ? meta.tokenVerified : null),
          liquiditySol:
            extraTokenInfo?.liquiditySol ??
            (typeof meta.liquiditySol === "number" ? meta.liquiditySol : null),
          previousLiquiditySol: extraTokenInfo?.previousLiquiditySol ?? null,
          tokenAgeHours: extraTokenInfo?.tokenAgeHours ?? null,
          top10HoldersPct: extraTokenInfo?.top10HoldersPct ?? null,
          mintAuthorityRenounced: extraTokenInfo?.mintAuthorityRenounced ?? null,
          freezeAuthorityRenounced: extraTokenInfo?.freezeAuthorityRenounced ?? null,
          scamFlagged:
            extraTokenInfo?.scamFlagged ??
            (typeof meta.scamFlagged === "boolean" ? meta.scamFlagged : null),
          metadataSupported: extraTokenInfo?.metadataSupported ?? null,
          minLiquiditySol: effectiveLimits.effectiveMinLiquiditySol,
        },
        nowIso,
      );

      if (!tokenCheck.allowed) {
        const reason = tokenCheck.reasons.join(" ");
        recordStage("TOKEN_SAFETY", "FAILED", reason);
        return finalize("REJECTED", "TOKEN_SAFETY", reason, {
          traderId: monitored.traderId,
          traderName: monitored.traderName,
        });
      }
      recordStage(
        "TOKEN_SAFETY",
        "PASSED",
        `Conservative token checks passed (${tokenCheck.dataCompletenessPct}% telemetry; ${tokenCheck.safetyDisclaimer}).`,
      );
    } else {
      recordStage(
        "TOKEN_SAFETY",
        "PASSED",
        `Exit (${event.classification}) allowed on verified mint ${event.tokenMint}.`,
      );
    }

    // Stage 4: Trader Scoring & Confidence Eligibility (for BUY entries)
    if (event.classification === "BUY") {
      const score = this.traderScores.get(monitored.traderId);
      if (score) {
        const confRank = CONFIDENCE_RANK[score.dataQuality.confidenceLevel];
        const minRank = CONFIDENCE_RANK[this.minTraderConfidence];
        if (score.rankingCategory === "Insufficient Data" || confRank < minRank) {
          const reason = `Trader ${monitored.traderName} has ${score.dataQuality.confidenceLevel} confidence (${score.rankingCategory}); minimum ${this.minTraderConfidence} required for PAPER BUY.`;
          recordStage("TRADER_ELIGIBILITY", "FAILED", reason);
          return finalize("REJECTED", "TRADER_ELIGIBILITY", reason, {
            traderId: monitored.traderId,
            traderName: monitored.traderName,
          });
        }
        recordStage(
          "TRADER_ELIGIBILITY",
          "PASSED",
          `Score ${score.overallScore}/100 (${score.rankingCategory}, ${score.dataQuality.confidenceLevel} confidence).`,
        );
      } else {
        const reason = `No verified trader score available for ${monitored.traderName} (insufficient confidence).`;
        recordStage("TRADER_ELIGIBILITY", "FAILED", reason);
        return finalize("REJECTED", "TRADER_ELIGIBILITY", reason, {
          traderId: monitored.traderId,
          traderName: monitored.traderName,
        });
      }
    } else {
      recordStage("TRADER_ELIGIBILITY", "PASSED", "Exit flow bypasses entry confidence gate.");
    }

    // Stage 5: Explicit Per-Trader Copy Authorization (BUY requires explicit activation; exits always allowed for open positions)
    if (event.classification === "BUY" && !effectiveLimits.canCopy) {
      const reason = effectiveLimits.blockReason ?? "Copy trading disabled for this trader.";
      recordStage("COPY_AUTHORIZATION", "FAILED", reason);
      return finalize("REJECTED", "COPY_AUTHORIZATION", reason, {
        traderId: monitored.traderId,
        traderName: monitored.traderName,
      });
    }
    recordStage(
      "COPY_AUTHORIZATION",
      "PASSED",
      event.classification === "BUY"
        ? `Explicit PAPER copy active (clamped limits: ${effectiveLimits.clampedByGlobalLimits.length}).`
        : "Exit flow authorized to close/reduce existing paper position.",
    );

    // Stage 6 & 7: Global/Individual Risk Checks + Paper Execution via CopyTradingEngine
    const enrichedEvent: NormalizedTraderActivityEvent = {
      ...event,
      providerMetadata: {
        ...(event.providerMetadata ?? {}),
        referencePriceSol:
          onChain.executionPriceSol ??
          onChain.currentMarketPriceSol ??
          event.providerMetadata?.referencePriceSol,
        liquiditySol:
          extraTokenInfo?.liquiditySol ?? event.providerMetadata?.liquiditySol ?? null,
        tokenVerified:
          extraTokenInfo?.verifiedMint ?? event.providerMetadata?.tokenVerified ?? true,
        scamFlagged: extraTokenInfo?.scamFlagged ?? event.providerMetadata?.scamFlagged ?? false,
      },
    };

    const action = await this.copyEngine.processEvent(enrichedEvent);

    if (action.outcome === "SKIPPED_DUPLICATE") {
      recordStage("RISK_CHECKS", "SKIPPED", action.reason);
      return finalize("SKIPPED_DUPLICATE", null, action.reason, {
        traderId: monitored.traderId,
        traderName: monitored.traderName,
      });
    }

    if (action.outcome === "HALTED_BY_STOP") {
      recordStage("RISK_CHECKS", "FAILED", action.reason);
      return finalize("HALTED", "RISK_CHECKS", action.reason, {
        traderId: monitored.traderId,
        traderName: monitored.traderName,
      });
    }

    if (action.outcome === "PAUSED_PROVIDER_OUTAGE") {
      recordStage("RISK_CHECKS", "FAILED", action.reason);
      return finalize("FAILED_OUTAGE", "RISK_CHECKS", action.reason, {
        traderId: monitored.traderId,
        traderName: monitored.traderName,
      });
    }

    const isExecuted =
      action.outcome === "EXECUTED_PAPER_BUY" ||
      action.outcome === "EXECUTED_PAPER_SELL" ||
      action.outcome === "EXECUTED_PAPER_PARTIAL_SELL";

    if (!isExecuted) {
      recordStage("RISK_CHECKS", "FAILED", action.reason);
      return finalize("REJECTED", "RISK_CHECKS", action.reason, {
        traderId: monitored.traderId,
        traderName: monitored.traderName,
      });
    }

    recordStage("RISK_CHECKS", "PASSED", "Global and clamped individual risk limits satisfied.");
    recordStage(
      "PAPER_EXECUTION",
      "PASSED",
      `${action.outcome} simulated at ${action.fill?.executedPriceSol ?? "N/A"} SOL (slippage ${action.fill?.slippageBps ?? 0} bps, fee ${action.fill?.totalFeeSol ?? 0} SOL).`,
    );

    // Stage 8: Persistence verification (never report success if persistence fails)
    const provisionalTrace: PipelineEventTrace = {
      id: `trace_pending_${this.traceSeq + 1}`,
      executionMode: "PAPER",
      isSimulated: true,
      idempotencyKey,
      walletAddress,
      txSignature,
      traderId: monitored.traderId,
      traderName: monitored.traderName,
      classification: event.classification,
      finalStatus: "COMPLETED_PAPER",
      failedStage: null,
      rejectionReason: null,
      stages,
      orderId: action.id,
      positionId: action.positionId ?? null,
      realizedPnlSol: null,
      processedAt: nowIso,
    };

    if (this.persistenceHook) {
      const persisted = await this.persistenceHook.persistExecution({
        trace: provisionalTrace,
        action,
      });
      if (!persisted.ok) {
        const reason = `Persistence failed: ${persisted.error ?? "Database write error"}`;
        recordStage("PERSISTENCE", "FAILED", reason);
        return finalize("FAILED_OUTAGE", "PERSISTENCE", reason, {
          traderId: monitored.traderId,
          traderName: monitored.traderName,
          orderId: action.id,
          positionId: action.positionId ?? null,
        });
      }
      recordStage("PERSISTENCE", "PASSED", "Order, position, and trace persisted.");
    } else {
      recordStage("PERSISTENCE", "PASSED", "In-memory PAPER execution state recorded.");
    }

    // Mark completed ONLY after persistence succeeds
    this.completedIdempotencyKeys.add(idempotencyKey);

    // Stage 9: Analytics & Monitoring
    recordStage(
      "ANALYTICS_AND_MONITORING",
      "PASSED",
      `Pipeline completed for ${monitored.traderName} (${action.outcome}).`,
    );

    return finalize("COMPLETED_PAPER", null, null, {
      traderId: monitored.traderId,
      traderName: monitored.traderName,
      orderId: action.id,
      positionId: action.positionId ?? null,
      realizedPnlSol: null,
    });
  }

  public runReconciliation(input: PaperReconciliationInput): PaperReconciliationReport {
    const report = reconcilePaperTradingState({
      ...input,
      nowIso: new Date(this.nowFn()).toISOString(),
    });
    this.lastReconciliation = report;
    return report;
  }

  public getOperatorStatus(): PipelineOperatorStatus {
    const engineState: PipelineOperatorStatus["engineState"] = this.globalStopped
      ? "STOPPED"
      : this.rpcOutageReason || this.databaseOutageReason
        ? "OUTAGE_PAUSED"
        : this.isProcessing
          ? "PROCESSING"
          : "READY";

    return {
      engineState,
      tradingMode: "PAPER_ONLY",
      lastSuccessfulCycleAt: this.lastSuccessfulCycleAt,
      totalProcessedEvents: this.totalProcessedEvents,
      completedPaperTrades: this.completedPaperTrades,
      pendingEventsCount: this.pendingEventsCount,
      rejectedEventsCount: this.rejectedEventsCount,
      duplicateEventsSkipped: this.duplicateEventsSkipped,
      outageBlockedCount: this.outageBlockedCount,
      minTraderConfidenceRequired: this.minTraderConfidence,
      walletSyncReports: this.getWalletSyncStatusReports(),
      recentTraces: [...this.recentTraces],
      lastReconciliation: this.lastReconciliation,
    };
  }
}
