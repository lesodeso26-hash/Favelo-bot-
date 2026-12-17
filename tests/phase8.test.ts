import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vite-plus/test";
import { RUNTIME_CONFIG, assertPaperTradingOnly } from "../src/config/runtime";
import { CopyTradingEngine } from "../src/modules/copy-trading";
import {
  FaveloDatabaseRepository,
  type BotOrderRow,
  type BotPositionRow,
  type WalletSyncCheckpointRow,
} from "../src/modules/database";
import {
  FaveloPipelineOrchestrator,
  buildWalletScopedIdempotencyKey,
  evaluateTokenSafety,
  reconcilePaperTradingState,
  validateOnChainEventData,
  type PipelinePersistenceHook,
} from "../src/modules/pipeline-orchestrator";
import { DEFAULT_RISK_SETTINGS } from "../src/modules/risk-management";
import type { NormalizedTraderActivityEvent } from "../src/modules/trader-activity";
import {
  createDefaultTraderCopyConfig,
  setTraderCopyEnabledExplicitly,
  type TraderScoreBreakdown,
} from "../src/modules/trader-selection";

/**
 * Isolated Deterministic Phase 8 E2E Test Harness.
 * Uses synthetic fixtures completely isolated from real user trading history.
 */
const NOW_MS = Date.parse("2026-12-14T15:00:00.000Z");
const WALLET_A = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const WALLET_B = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const WALLET_UNVERIFIED = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const MINT_VALID = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const MINT_VALID_2 = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const SIG_BUY_1 =
  "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const SIG_PARTIAL_1 =
  "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAnRqrjeEZrDEPv4Q4v2R7Y5u1n1zP1c8w4o5V7h1u6L2P1";
const SIG_SELL_1 =
  "3tGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAnRqrjeEZrDEPv4Q4v2R7Y5u1n1zP1c8w4o5V7h1u6L2P2";
const SIG_SHARED_TX =
  "2uGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAnRqrjeEZrDEPv4Q4v2R7Y5u1n1zP1c8w4o5V7h1u6L2P3";

function makeScore(
  traderId: string,
  traderName: string,
  confidenceLevel: "LOW" | "MEDIUM" | "HIGH",
): TraderScoreBreakdown {
  return {
    traderId,
    traderName,
    walletAddresses: [WALLET_A],
    configVersion: "v1.0.0",
    overallScore: confidenceLevel === "HIGH" ? 82 : confidenceLevel === "MEDIUM" ? 68 : 30,
    rawWeightedScore: 82,
    metricScores: [],
    positiveFactors: [],
    negativeFactors: [],
    dataQuality: {
      sampleSize: confidenceLevel === "HIGH" ? 30 : confidenceLevel === "MEDIUM" ? 12 : 2,
      verifiedTransactionsCount: 30,
      closedPaperTradesCount: 10,
      dataCoveragePct: confidenceLevel === "LOW" ? 20 : 85,
      confidenceLevel,
      confidenceScore: confidenceLevel === "HIGH" ? 90 : confidenceLevel === "MEDIUM" ? 65 : 20,
      smallSamplePenalty: confidenceLevel === "HIGH" ? 0 : 12,
      isIncompleteHistory: confidenceLevel === "LOW",
      isStale: false,
      dataSources: ["solana-rpc"],
      lastDataTimestamp: new Date(NOW_MS - 600_000).toISOString(),
      warnings: [],
    },
    originalWalletPerformance: {
      source: "solana-rpc",
      verifiedTransactions: 30,
      windowLabel: "30d",
      realizedPnlPct: 80,
      winRatePct: 72,
      totalTradesReported: 30,
      volumeSol: 120,
      averageHoldingTimeMs: null,
      backfillCompleted: true,
      lastSyncedAt: new Date(NOW_MS - 600_000).toISOString(),
    },
    simulatedCopyPerformance: {
      executionMode: "PAPER",
      isSimulated: true,
      totalCopiedTrades: 10,
      closedCopiedTrades: 10,
      openCopiedPositions: 0,
      winRatePct: 70,
      profitFactor: 2.1,
      realizedPnlSol: 1.2,
      unrealizedPnlSol: 0,
      averageProfitSol: 0.2,
      averageLossSol: -0.08,
      maxDrawdownPct: 4.5,
      averageHoldingTimeMs: 3_600_000,
      acceptedSignals: 10,
      rejectedSignals: 0,
      rejectionRatePct: 0,
    },
    performanceTrend: "STABLE",
    rankingCategory: confidenceLevel === "LOW" ? "Insufficient Data" : "Top Performing",
    riskClassification: confidenceLevel === "LOW" ? "UNKNOWN" : "LOW",
    updatedAt: new Date(NOW_MS).toISOString(),
  };
}

function makeSyntheticEvent(
  overrides: Partial<NormalizedTraderActivityEvent> = {},
): NormalizedTraderActivityEvent {
  return {
    txSignature: SIG_BUY_1,
    traderId: "t1",
    walletAddress: WALLET_A,
    slot: 330_000_001,
    blockTimestamp: new Date(NOW_MS - 30_000).toISOString(),
    detectedAt: new Date(NOW_MS).toISOString(),
    detectionDelayMs: 30_000,
    classification: "BUY",
    confidence: 0.95,
    classificationReason: "Verified finalized SOL->SPL balance delta",
    finality: "finalized",
    tokenMint: MINT_VALID,
    tokenSymbol: "BONK",
    solAmount: 1,
    tokenAmount: 1000, // derived execution price = 0.001 SOL
    partialSellPct: null,
    sources: ["solana-rpc"],
    primarySource: "solana-rpc",
    discrepancies: [],
    providerMetadata: {
      referencePriceSol: 0.001,
      currentMarketPriceSol: 0.00102,
      liquiditySol: 180,
      tokenVerified: true,
      scamFlagged: false,
    },
    ...overrides,
  };
}

function createHarness(options: {
  persistenceHook?: PipelinePersistenceHook;
  traderConfidence?: "LOW" | "MEDIUM" | "HIGH";
  copyEnabled?: boolean;
  maxExposurePerTraderPct?: number;
} = {}) {
  const risk = {
    ...DEFAULT_RISK_SETTINGS,
    ...(options.maxExposurePerTraderPct !== undefined
      ? { maxExposurePerTraderPct: options.maxExposurePerTraderPct }
      : {}),
  };
  const copyEngine = new CopyTradingEngine({
    startingCapitalSol: 25,
    riskSettings: risk,
    nowFn: () => NOW_MS,
  });
  const orchestrator = new FaveloPipelineOrchestrator({
    copyEngine,
    riskSettings: risk,
    minTraderConfidence: "MEDIUM",
    persistenceHook: options.persistenceHook,
    nowFn: () => NOW_MS,
  });

  orchestrator.setMonitoredWallets([
    { traderId: "t1", traderName: "AlphaSol", walletAddress: WALLET_A, verified: true, active: true },
    { traderId: "t2", traderName: "BetaSol", walletAddress: WALLET_B, verified: true, active: true },
    {
      traderId: "t3",
      traderName: "UnverifiedWallet",
      walletAddress: WALLET_UNVERIFIED,
      verified: false,
      active: true,
    },
  ]);

  orchestrator.setTraderScores([
    makeScore("t1", "AlphaSol", options.traderConfidence ?? "HIGH"),
    makeScore("t2", "BetaSol", "HIGH"),
  ]);

  const cfg1 = setTraderCopyEnabledExplicitly(
    createDefaultTraderCopyConfig("t1"),
    options.copyEnabled ?? true,
  );
  const cfg2 = setTraderCopyEnabledExplicitly(createDefaultTraderCopyConfig("t2"), true);
  orchestrator.setTraderCopyConfigs([cfg1, cfg2]);

  return { copyEngine, orchestrator };
}

describe("Phase 8: End-to-End Integration, Data Integrity & Paper-Trading Readiness", () => {
  test("1. Security locks remain strictly PAPER_ONLY and €0/month in Phase 8", () => {
    expect(RUNTIME_CONFIG.phase).toBe(8);
    expect(RUNTIME_CONFIG.version).toBe("0.9.0");
    expect(RUNTIME_CONFIG.tradingMode).toBe("PAPER_ONLY");
    expect(RUNTIME_CONFIG.liveTradingEnabled).toBe(false);
    expect(RUNTIME_CONFIG.autoTradingEnabled).toBe(false);
    expect(RUNTIME_CONFIG.monthlyBudgetEur).toBe(0);
    expect(() => assertPaperTradingOnly()).not.toThrow();
  });

  test("2. E2E flow: Valid BUY -> PARTIAL_SELL (50%) -> Full SELL with remaining position math & full 9-stage traces", async () => {
    const { copyEngine, orchestrator } = createHarness();

    // BUY
    const buyTrace = await orchestrator.processEvent(makeSyntheticEvent());
    expect(buyTrace.finalStatus).toBe("COMPLETED_PAPER");
    expect(buyTrace.failedStage).toBeNull();
    expect(buyTrace.stages.every((s) => s.status === "PASSED")).toBe(true);
    expect(buyTrace.stages.length).toBe(9);
    expect(copyEngine.getOpenPositions().length).toBe(1);
    const initialQty = copyEngine.getOpenPositions()[0].tokenQuantity;

    // PARTIAL_SELL (50%)
    const partialTrace = await orchestrator.processEvent(
      makeSyntheticEvent({
        txSignature: SIG_PARTIAL_1,
        slot: 330_000_010,
        classification: "PARTIAL_SELL",
        partialSellPct: 50,
        solAmount: 0.75,
        tokenAmount: 500, // 0.0015 SOL execution price
        providerMetadata: {
          referencePriceSol: 0.0015,
          liquiditySol: 180,
          tokenVerified: true,
          scamFlagged: false,
        },
      }),
    );
    expect(partialTrace.finalStatus).toBe("COMPLETED_PAPER");
    expect(copyEngine.getOpenPositions().length).toBe(1);
    expect(copyEngine.getOpenPositions()[0].tokenQuantity).toBeCloseTo(initialQty * 0.5, 4);

    // Full SELL
    const sellTrace = await orchestrator.processEvent(
      makeSyntheticEvent({
        txSignature: SIG_SELL_1,
        slot: 330_000_020,
        classification: "SELL",
        solAmount: 0.8,
        tokenAmount: 500, // 0.0016 SOL execution price
        providerMetadata: {
          referencePriceSol: 0.0016,
          liquiditySol: 180,
          tokenVerified: true,
          scamFlagged: false,
        },
      }),
    );
    expect(sellTrace.finalStatus).toBe("COMPLETED_PAPER");
    expect(copyEngine.getOpenPositions().length).toBe(0);
    expect(copyEngine.getClosedPositions().length).toBe(1);
    expect(copyEngine.getStatus().realizedPnlSol).toBeGreaterThan(0);
  });

  test("3. Rejects unverified wallet, UNKNOWN event, invalid token mint, missing liquidity, and invalid/divergent price", async () => {
    const { orchestrator } = createHarness();

    // Unverified wallet
    const unverified = await orchestrator.processEvent(
      makeSyntheticEvent({ walletAddress: WALLET_UNVERIFIED }),
    );
    expect(unverified.finalStatus).toBe("REJECTED");
    expect(unverified.failedStage).toBe("WALLET_VERIFICATION");

    // UNKNOWN event
    const unknown = await orchestrator.processEvent(
      makeSyntheticEvent({ classification: "UNKNOWN" }),
    );
    expect(unknown.finalStatus).toBe("REJECTED");
    expect(unknown.failedStage).toBe("ONCHAIN_VALIDATION");

    // Invalid token mint
    const badMint = await orchestrator.processEvent(
      makeSyntheticEvent({ tokenMint: "not-a-valid-mint" }),
    );
    expect(badMint.finalStatus).toBe("REJECTED");
    expect(badMint.failedStage).toBe("ONCHAIN_VALIDATION");

    // Missing liquidity
    const missingLiq = await orchestrator.processEvent(
      makeSyntheticEvent({
        providerMetadata: { referencePriceSol: 0.001, liquiditySol: null, tokenVerified: true },
      }),
    );
    expect(missingLiq.finalStatus).toBe("REJECTED");
    expect(missingLiq.failedStage).toBe("ONCHAIN_VALIDATION");

    // Invalid / divergent price
    const badPrice = await orchestrator.processEvent(
      makeSyntheticEvent({
        solAmount: 1,
        tokenAmount: 1000, // derived 0.001
        providerMetadata: { referencePriceSol: 0.01, liquiditySol: 180, tokenVerified: true }, // 10x mismatch
      }),
    );
    expect(badPrice.finalStatus).toBe("REJECTED");
    expect(badPrice.failedStage).toBe("ONCHAIN_VALIDATION");
  });

  test("4. Token intelligence uses conservative rules and never claims a token is guaranteed safe", () => {
    const incomplete = evaluateTokenSafety({
      tokenMint: MINT_VALID,
      tokenSymbol: "BONK",
      verifiedMint: null,
      liquiditySol: 100,
      minLiquiditySol: 25,
    });
    expect(incomplete.allowed).toBe(false);
    expect(incomplete.verdict).toBe("REJECTED_INCOMPLETE_DATA");

    const eligible = evaluateTokenSafety({
      tokenMint: MINT_VALID,
      tokenSymbol: "BONK",
      verifiedMint: true,
      liquiditySol: 100,
      previousLiquiditySol: 105,
      tokenAgeHours: 48,
      top10HoldersPct: 28,
      mintAuthorityRenounced: true,
      freezeAuthorityRenounced: true,
      scamFlagged: false,
      metadataSupported: true,
      minLiquiditySol: 25,
    });
    expect(eligible.allowed).toBe(true);
    expect(eligible.safetyDisclaimer).toBe("NO_BLOCKING_RISK_DETECTED_NOT_GUARANTEED_SAFE");

    // Validate on-chain provenance distinguishes execution price vs current market price
    const onChain = validateOnChainEventData(makeSyntheticEvent());
    expect(onChain.valid).toBe(true);
    expect(onChain.executionPriceSol).toBe(0.001);
    expect(onChain.currentMarketPriceSol).toBe(0.00102);
    expect(onChain.provenance.executionPrice.source).toContain("derived_balance_delta");
  });

  test("5. Rejects insufficient trader confidence, copy disabled, global STOP, and global risk limit exceeded", async () => {
    // Insufficient trader confidence (LOW)
    const lowConfHarness = createHarness({ traderConfidence: "LOW" });
    const lowConfRes = await lowConfHarness.orchestrator.processEvent(makeSyntheticEvent());
    expect(lowConfRes.finalStatus).toBe("REJECTED");
    expect(lowConfRes.failedStage).toBe("TRADER_ELIGIBILITY");

    // Copy disabled for trader
    const disabledHarness = createHarness({ copyEnabled: false });
    const disabledRes = await disabledHarness.orchestrator.processEvent(makeSyntheticEvent());
    expect(disabledRes.finalStatus).toBe("REJECTED");
    expect(disabledRes.failedStage).toBe("COPY_AUTHORIZATION");

    // Global STOP activated + manual resume respects provider outages
    const stopHarness = createHarness();
    stopHarness.orchestrator.setGlobalStop(true);
    const haltedRes = await stopHarness.orchestrator.processEvent(makeSyntheticEvent());
    expect(haltedRes.finalStatus).toBe("HALTED");

    stopHarness.orchestrator.setProviderOutages({ rpcOutageReason: "RPC 429 rate limit" });
    const blockedResume = stopHarness.orchestrator.manualResume();
    expect(blockedResume.resumed).toBe(false);

    // Global risk limit exceeded (maxExposurePerTraderPct = 0.5% < order size ~5%)
    const riskHarness = createHarness({ maxExposurePerTraderPct: 0.5 });
    const riskRes = await riskHarness.orchestrator.processEvent(makeSyntheticEvent());
    expect(riskRes.finalStatus).toBe("REJECTED");
    expect(riskRes.failedStage).toBe("RISK_CHECKS");
  });

  test("6. Duplicate transaction skipped, while distinct monitored wallets on the SAME txSignature stay independent", async () => {
    const { copyEngine, orchestrator } = createHarness();

    const evWalletA = makeSyntheticEvent({
      txSignature: SIG_SHARED_TX,
      walletAddress: WALLET_A,
      traderId: "t1",
      tokenMint: MINT_VALID,
    });
    const evWalletB = makeSyntheticEvent({
      txSignature: SIG_SHARED_TX,
      walletAddress: WALLET_B,
      traderId: "t2",
      tokenMint: MINT_VALID_2,
      tokenSymbol: "WIF",
    });

    const firstA = await orchestrator.processEvent(evWalletA);
    expect(firstA.finalStatus).toBe("COMPLETED_PAPER");

    // Replaying exact same wallet + signature -> SKIPPED_DUPLICATE
    const dupA = await orchestrator.processEvent(evWalletA);
    expect(dupA.finalStatus).toBe("SKIPPED_DUPLICATE");

    // Different monitored wallet on the exact same txSignature -> processed independently!
    const firstB = await orchestrator.processEvent(evWalletB);
    expect(firstB.finalStatus).toBe("COMPLETED_PAPER");
    expect(copyEngine.getOpenPositions().length).toBe(2);
  });

  test("7. Handles RPC outage, Database outage, restart during processing, and recovery without duplicate positions", async () => {
    // RPC outage
    const rpcHarness = createHarness();
    rpcHarness.orchestrator.setProviderOutages({ rpcOutageReason: "Solana RPC timeout" });
    const rpcRes = await rpcHarness.orchestrator.processEvent(makeSyntheticEvent());
    expect(rpcRes.finalStatus).toBe("FAILED_OUTAGE");
    expect(rpcRes.failedStage).toBe("ONCHAIN_VALIDATION");

    // Database outage during persistence -> NEVER reports COMPLETED_PAPER
    const dbFailHarness = createHarness({
      persistenceHook: {
        persistExecution: async () => ({ ok: false, error: "Supabase connection reset" }),
      },
    });
    const dbRes = await dbFailHarness.orchestrator.processEvent(makeSyntheticEvent());
    expect(dbRes.finalStatus).toBe("FAILED_OUTAGE");
    expect(dbRes.failedStage).toBe("PERSISTENCE");

    // Restart during processing & recovery without duplicate positions
    const persistedKeys: string[] = [];
    const run1 = createHarness({
      persistenceHook: {
        persistExecution: async ({ trace }) => {
          persistedKeys.push(trace.idempotencyKey);
          return { ok: true };
        },
      },
    });
    const res1 = await run1.orchestrator.processEvent(makeSyntheticEvent({ txSignature: SIG_BUY_1 }));
    expect(res1.finalStatus).toBe("COMPLETED_PAPER");
    expect(persistedKeys).toContain(buildWalletScopedIdempotencyKey(WALLET_A, SIG_BUY_1));

    // Simulate process restart with fresh orchestrator hydrated from persisted keys
    const run2 = createHarness();
    run2.orchestrator.hydrateCompletedIdempotencyKeys(persistedKeys);
    const replayAfterRestart = await run2.orchestrator.processBatch([
      makeSyntheticEvent({ txSignature: SIG_BUY_1, slot: 330_000_001 }),
      makeSyntheticEvent({
        txSignature: SIG_SHARED_TX,
        slot: 330_000_002,
        tokenMint: MINT_VALID_2,
        tokenSymbol: "WIF",
      }),
    ]);

    expect(replayAfterRestart[0].finalStatus).toBe("SKIPPED_DUPLICATE");
    expect(replayAfterRestart[1].finalStatus).toBe("COMPLETED_PAPER");
    expect(run2.copyEngine.getOpenPositions().length).toBe(1);
  });

  test("8. Non-overlapping per-wallet sync guard & stale/incomplete history coverage diagnostics", async () => {
    const { orchestrator } = createHarness();
    const staleCheckpoint: WalletSyncCheckpointRow = {
      id: "cp1",
      owner_id: "u1",
      trader_id: "t1",
      wallet_address: WALLET_A,
      last_signature: SIG_BUY_1,
      backfill_cursor: null,
      backfill_completed: false,
      last_slot: 330_000_001,
      last_synced_at: new Date(NOW_MS - 100 * 3_600_000).toISOString(), // 100h old
      total_events_ingested: 5,
      consecutive_failures: 0,
      last_error: null,
      updated_at: new Date(NOW_MS - 100 * 3_600_000).toISOString(),
    };
    orchestrator.setCheckpoints([staleCheckpoint]);

    const reports = orchestrator.getWalletSyncStatusReports();
    const reportA = reports.find((r) => r.walletAddress === WALLET_A)!;
    expect(reportA.syncState).toBe("STALE");
    expect(reportA.warnings.some((w) => w.includes("stale"))).toBe(true);

    // Non-overlapping sync lock test
    let releaseFirst!: () => void;
    const firstPromise = orchestrator.runGuardedWalletSync(
      WALLET_A,
      () => new Promise<string>((resolve) => {
        releaseFirst = () => resolve("done");
      }),
    );
    const overlapping = await orchestrator.runGuardedWalletSync(WALLET_A, async () => "overlap");
    expect(overlapping.started).toBe(false);
    expect(overlapping.skippedReason).toContain("overlapping sync prevented");
    releaseFirst();
    const finished = await firstPromise;
    expect(finished.started).toBe(true);
    expect(finished.result).toBe("done");
  });

  test("9. Paper-trading reconciliation detects inconsistencies without silently mutating historical records", () => {
    const validPos: BotPositionRow = {
      id: "pos1",
      owner_id: "u1",
      execution_mode: "PAPER",
      token_mint: MINT_VALID,
      token_symbol: "BONK",
      size_sol: 1,
      initial_size_sol: 1,
      token_quantity: 1000,
      entry_price_sol: 0.001,
      current_price_sol: 0.0012,
      exit_price_sol: 0.0012,
      realized_pnl_sol: 0.2,
      status: "closed",
      source_trader_id: "t1",
      source_trader_name: "AlphaSol",
      source_wallet_address: WALLET_A,
      source_tx_signature: SIG_BUY_1,
      opened_at: new Date(NOW_MS - 7_200_000).toISOString(),
      closed_at: new Date(NOW_MS - 3_600_000).toISOString(),
      is_simulated: true,
    };

    const consistent = reconcilePaperTradingState({
      events: [],
      signals: [],
      orders: [],
      positions: [validPos],
      nowIso: new Date(NOW_MS).toISOString(),
    });
    expect(consistent.status).toBe("CONSISTENT");
    expect(consistent.summary.historicalRecordsMutated).toBe(false);

    // Inject orphan order + missing closed_at on closed position
    const orphanOrder: BotOrderRow = {
      id: "ord1",
      owner_id: "u1",
      copy_signal_id: null,
      idempotency_key: "k1",
      execution_mode: "PAPER",
      token_mint: MINT_VALID,
      token_symbol: "BONK",
      side: "BUY",
      size_sol: 1,
      status: "simulated_filled",
      position_id: "missing-pos-id",
      is_simulated: true,
      created_at: new Date(NOW_MS).toISOString(),
    };
    const brokenPos: BotPositionRow = { ...validPos, id: "pos2", closed_at: null };

    const inconsistent = reconcilePaperTradingState({
      events: [],
      signals: [],
      orders: [orphanOrder],
      positions: [brokenPos],
      nowIso: new Date(NOW_MS).toISOString(),
    });
    expect(inconsistent.status).toBe("INCONSISTENCIES_DETECTED");
    expect(inconsistent.findings.some((f) => f.category === "ORPHAN_ORDER")).toBe(true);
    expect(inconsistent.findings.some((f) => f.category === "POSITION_STATE_MISMATCH")).toBe(true);
    expect(brokenPos.closed_at).toBeNull(); // Historical record was NOT mutated
  });

  test("10. Phase 8 database repository persistence works for traces, reconciliation reports, and sync snapshots", async () => {
    const store = new Map<string, Record<string, unknown>[]>();
    let seq = 0;
    const mockClient = {
      from(table: string) {
        const getRows = () => {
          if (!store.has(table)) store.set(table, []);
          return store.get(table)!;
        };
        return {
          insert(payload: Record<string, unknown>) {
            const row = { id: `r_${++seq}`, processed_at: new Date(NOW_MS).toISOString(), ...payload };
            getRows().push(row);
            return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
          },
          select() {
            return {
              eq() {
                return {
                  order() {
                    return {
                      limit: async () => ({ data: getRows(), error: null }),
                    };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const repo = new FaveloDatabaseRepository(mockClient, "u1");
    const traceRes = await repo.recordPipelineEventTrace({
      idempotencyKey: buildWalletScopedIdempotencyKey(WALLET_A, SIG_BUY_1),
      walletAddress: WALLET_A,
      txSignature: SIG_BUY_1,
      traderId: "t1",
      classification: "BUY",
      finalStatus: "COMPLETED_PAPER",
      failedStage: null,
      rejectionReason: null,
      stages: [],
      orderId: "ord1",
      positionId: "pos1",
    });
    expect(traceRes.ok).toBe(true);

    const reconRes = await repo.recordReconciliationReport({
      status: "CONSISTENT",
      checkedEventsCount: 1,
      checkedSignalsCount: 1,
      checkedOrdersCount: 1,
      checkedPositionsCount: 1,
      inconsistencyCount: 0,
      findings: [],
      summary: { historicalRecordsMutated: false },
    });
    expect(reconRes.ok).toBe(true);

    const syncRes = await repo.recordSyncCoverageSnapshot({
      traderId: "t1",
      walletAddress: WALLET_A,
      syncState: "SYNCED",
      backfillCompleted: true,
      lastSyncedAt: new Date(NOW_MS).toISOString(),
      lastSignature: SIG_BUY_1,
      totalEventsIngested: 10,
      consecutiveFailures: 0,
      warnings: [],
    });
    expect(syncRes.ok).toBe(true);

    const listedTraces = await repo.listPipelineEventTraces();
    const listedRecons = await repo.listReconciliationReports();
    expect(listedTraces.ok && listedTraces.data.length).toBe(1);
    expect(listedRecons.ok && listedRecons.data.length).toBe(1);
  });
});
