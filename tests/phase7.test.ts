import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vite-plus/test";
import { RUNTIME_CONFIG, assertPaperTradingOnly } from "../src/config/runtime";
import { CopyTradingEngine } from "../src/modules/copy-trading";
import {
  FaveloDatabaseRepository,
  type BotPositionRow,
  type CopySignalRow,
  type TrackedTraderRow,
  type TraderEventRow,
  type TraderPerformanceRow,
  type TraderWalletRow,
  type WalletSyncCheckpointRow,
} from "../src/modules/database";
import { DEFAULT_RISK_SETTINGS } from "../src/modules/risk-management";
import type { NormalizedTraderActivityEvent } from "../src/modules/trader-activity";
import {
  TraderScoringEngine,
  computePaperAllocationPlan,
  createDefaultTraderCopyConfig,
  detectPerformanceChanges,
  pauseTraderCopying,
  rankMonitoredTraders,
  resolveEffectiveTraderLimits,
  resumeTraderCopyingManually,
  runChronologicalStrategyValidation,
  setTraderCopyEnabledExplicitly,
  type HistoricalPaperTradeSample,
} from "../src/modules/trader-selection";

const WALLET_A = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const WALLET_B = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const MINT_BONK = "So11111111111111111111111111111111111111112";
const MINT_WIF = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NOW_MS = Date.parse("2026-12-14T12:00:00.000Z");

function makeTrader(id: string, name: string): TrackedTraderRow {
  return {
    id,
    owner_id: "u1",
    display_name: name,
    status: "active",
    notes: null,
    is_demo: false,
    discovery_source: "pumpfun",
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-12-14T00:00:00.000Z",
  };
}

function makeWallet(id: string, traderId: string, addr: string): TraderWalletRow {
  return {
    id,
    owner_id: "u1",
    trader_id: traderId,
    public_address: addr,
    chain: "solana",
    label: "Primary",
    is_active: true,
    last_seen_slot: 300_000_000,
    created_at: "2026-11-01T00:00:00.000Z",
  };
}

function makeEvents(count: number, walletId: string, mint = MINT_BONK): TraderEventRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `ev_${walletId}_${i}`,
    owner_id: "u1",
    trader_wallet_id: walletId,
    source_adapter: "solana-rpc",
    idempotency_key: `k_${walletId}_${i}`,
    tx_signature: `sig_${walletId}_${i}`,
    slot: 300_000_000 + i,
    side: "BUY",
    token_mint: mint,
    token_symbol: "BONK",
    amount_sol: 1,
    token_amount: 100,
    observed_at: new Date(NOW_MS - (count - i) * 3_600_000).toISOString(),
  }));
}

function makeClosedPositions(
  pnls: number[],
  traderId: string,
  walletAddr: string,
  mint = MINT_BONK,
): BotPositionRow[] {
  return pnls.map((pnl, i) => ({
    id: `pos_${traderId}_${i}`,
    owner_id: "u1",
    execution_mode: "PAPER",
    token_mint: mint,
    token_symbol: "BONK",
    size_sol: 1,
    initial_size_sol: 1,
    token_quantity: 100,
    entry_price_sol: 0.01,
    current_price_sol: 0.01,
    exit_price_sol: 0.01 + pnl / 100,
    realized_pnl_sol: pnl,
    status: "closed",
    source_trader_id: traderId,
    source_trader_name: traderId,
    source_wallet_address: walletAddr,
    source_tx_signature: `sig_${traderId}_${i}`,
    opened_at: new Date(NOW_MS - (pnls.length - i) * 7_200_000).toISOString(),
    closed_at: new Date(NOW_MS - (pnls.length - i) * 7_200_000 + 3_600_000).toISOString(),
    is_simulated: true,
  }));
}

function makeCheckpoint(traderId: string, addr: string, backfillCompleted: boolean, lastSyncedAt: string): WalletSyncCheckpointRow {
  return {
    id: `cp_${traderId}`,
    owner_id: "u1",
    trader_id: traderId,
    wallet_address: addr,
    last_signature: "sig-last",
    backfill_cursor: null,
    backfill_completed: backfillCompleted,
    last_slot: 300_000_000,
    last_synced_at: lastSyncedAt,
    total_events_ingested: 25,
    consecutive_failures: 0,
    last_error: null,
    updated_at: lastSyncedAt,
  };
}

function makeInMemorySupabaseMock() {
  const store = new Map<string, Record<string, unknown>[]>();
  let idSeq = 0;

  const client = {
    from(table: string) {
      const getRows = () => {
        if (!store.has(table)) store.set(table, []);
        return store.get(table)!;
      };
      return {
        insert(payload: Record<string, unknown>) {
          idSeq += 1;
          const row = {
            id: `row_${idSeq}`,
            created_at: new Date(NOW_MS).toISOString(),
            updated_at: new Date(NOW_MS).toISOString(),
            computed_at: new Date(NOW_MS).toISOString(),
            generated_at: new Date(NOW_MS).toISOString(),
            detected_at: new Date(NOW_MS).toISOString(),
            evaluated_at: new Date(NOW_MS).toISOString(),
            ...payload,
          };
          getRows().push(row);
          return {
            select() {
              return {
                single: async () => ({ data: row, error: null }),
              };
            },
          };
        },
        upsert(payload: Record<string, unknown>) {
          const rows = getRows();
          const idx = rows.findIndex(
            (r) => r.owner_id === payload.owner_id && r.trader_id === payload.trader_id,
          );
          const row = {
            id: idx >= 0 ? rows[idx].id : `row_${++idSeq}`,
            updated_at: new Date(NOW_MS).toISOString(),
            ...payload,
          };
          if (idx >= 0) rows[idx] = row;
          else rows.push(row);
          return {
            select() {
              return {
                single: async () => ({ data: row, error: null }),
              };
            },
          };
        },
        select() {
          const filters: Array<[string, unknown]> = [];
          const chain = {
            eq(col: string, val: unknown) {
              filters.push([col, val]);
              return chain;
            },
            order() {
              return chain;
            },
            limit(n: number) {
              const filtered = getRows().filter((r) =>
                filters.every(([c, v]) => r[c] === v),
              );
              return Promise.resolve({ data: filtered.slice(0, n), error: null });
            },
            then(resolve: (v: { data: Record<string, unknown>[]; error: null }) => void) {
              const filtered = getRows().filter((r) =>
                filters.every(([c, v]) => r[c] === v),
              );
              resolve({ data: filtered, error: null });
            },
          };
          return chain;
        },
      };
    },
  };

  return { client: client as unknown as SupabaseClient, store };
}

describe("Phase 7: Intelligent Trader Selection & Copy Optimization", () => {
  test("1. Safety locks remain strictly PAPER_ONLY and €0/month in Phase 7", () => {
    expect(RUNTIME_CONFIG.phase).toBeGreaterThanOrEqual(7);
    expect(RUNTIME_CONFIG.tradingMode).toBe("PAPER_ONLY");
    expect(RUNTIME_CONFIG.liveTradingEnabled).toBe(false);
    expect(RUNTIME_CONFIG.autoTradingEnabled).toBe(false);
    expect(RUNTIME_CONFIG.monthlyBudgetEur).toBe(0);
    expect(() => assertPaperTradingOnly()).not.toThrow();
  });

  test("2. Insufficient historical data is explicitly flagged and never treated as zero profit or loss", () => {
    const engine = new TraderScoringEngine();
    const score = engine.evaluateTrader({
      trader: makeTrader("t-new", "FreshWallet"),
      wallets: [makeWallet("w-new", "t-new", WALLET_A)],
      events: [],
      signals: [],
      positions: [],
      performance: [],
      checkpoints: [],
      nowMs: NOW_MS,
    });

    expect(score.rankingCategory).toBe("Insufficient Data");
    expect(score.dataQuality.confidenceLevel).toBe("LOW");
    expect(score.dataQuality.sampleSize).toBe(0);
    expect(score.dataQuality.dataCoveragePct).toBe(0);
    expect(score.metricScores.every((m) => m.score === null && !m.measurable)).toBe(true);
    expect(score.originalWalletPerformance.realizedPnlPct).toBeNull();
    expect(score.simulatedCopyPerformance.winRatePct).toBeNull();
  });

  test("3. Incomplete wallet history, stale sync, and missing liquidity data produce explicit warnings", () => {
    const engine = new TraderScoringEngine();
    const staleIso = new Date(NOW_MS - 120 * 3_600_000).toISOString(); // 120h old (> 72h)
    const score = engine.evaluateTrader({
      trader: makeTrader("t-inc", "PartialWallet"),
      wallets: [makeWallet("w-inc", "t-inc", WALLET_A)],
      events: makeEvents(6, "w-inc", MINT_BONK),
      signals: [],
      positions: [],
      performance: [],
      checkpoints: [makeCheckpoint("t-inc", WALLET_A, false, staleIso)],
      tokenLiquidityByMint: { [MINT_BONK]: null }, // missing liquidity data
      nowMs: NOW_MS,
    });

    expect(score.dataQuality.isIncompleteHistory).toBe(true);
    expect(score.dataQuality.isStale).toBe(true);
    expect(score.dataQuality.warnings.some((w) => w.includes("backfill incomplete"))).toBe(true);
    expect(score.dataQuality.warnings.some((w) => w.includes("stale"))).toBe(true);
    expect(score.dataQuality.warnings.some((w) => w.includes("Liquidity data missing"))).toBe(true);
  });

  test("4. Small sample sizes receive an explicit penalty compared to high-confidence sample sizes", () => {
    const engine = new TraderScoringEngine();
    const freshIso = new Date(NOW_MS - 3_600_000).toISOString();
    const perfSmall: TraderPerformanceRow = {
      id: "pf1",
      owner_id: "u1",
      trader_id: "t-small",
      window_label: "30d",
      realized_pnl_pct: 60,
      winrate_pct: 75,
      total_trades: 6,
      volume_sol: 20,
      computed_at: freshIso,
    };
    const perfLarge: TraderPerformanceRow = {
      ...perfSmall,
      id: "pf2",
      trader_id: "t-large",
      total_trades: 30,
    };

    const smallScore = engine.evaluateTrader({
      trader: makeTrader("t-small", "SmallSample"),
      wallets: [makeWallet("w1", "t-small", WALLET_A)],
      events: makeEvents(6, "w1"),
      signals: [],
      positions: makeClosedPositions([0.3, 0.2, 0.25, 0.15], "t-small", WALLET_A),
      performance: [perfSmall],
      checkpoints: [makeCheckpoint("t-small", WALLET_A, true, freshIso)],
      tokenLiquidityByMint: { [MINT_BONK]: 120 },
      nowMs: NOW_MS,
    });

    const largeScore = engine.evaluateTrader({
      trader: makeTrader("t-large", "LargeSample"),
      wallets: [makeWallet("w2", "t-large", WALLET_B)],
      events: makeEvents(30, "w2"),
      signals: [],
      positions: makeClosedPositions([0.3, 0.2, 0.25, 0.15], "t-large", WALLET_B),
      performance: [perfLarge],
      checkpoints: [makeCheckpoint("t-large", WALLET_B, true, freshIso)],
      tokenLiquidityByMint: { [MINT_BONK]: 120 },
      nowMs: NOW_MS,
    });

    expect(smallScore.dataQuality.smallSamplePenalty).toBeGreaterThan(0);
    expect(largeScore.dataQuality.smallSamplePenalty).toBe(0);
    expect(largeScore.overallScore).toBeGreaterThan(smallScore.overallScore);
    expect(largeScore.dataQuality.confidenceLevel).toBe("HIGH");
    expect(smallScore.dataQuality.confidenceLevel).toBe("LOW");
  });

  test("5. Score strictly separates Original Wallet Performance from Simulated Copy Performance and tracks ranking updates", () => {
    const engine = new TraderScoringEngine();
    const freshIso = new Date(NOW_MS - 1_800_000).toISOString();

    const s1 = engine.evaluateTrader({
      trader: makeTrader("t1", "AlphaPro"),
      wallets: [makeWallet("w1", "t1", WALLET_A)],
      events: makeEvents(28, "w1"),
      signals: [],
      positions: makeClosedPositions([0.4, 0.35, -0.05, 0.3, 0.25, 0.2], "t1", WALLET_A),
      performance: [
        {
          id: "p1",
          owner_id: "u1",
          trader_id: "t1",
          window_label: "30d",
          realized_pnl_pct: 120,
          winrate_pct: 80,
          total_trades: 28,
          volume_sol: 250,
          computed_at: freshIso,
        },
      ],
      checkpoints: [makeCheckpoint("t1", WALLET_A, true, freshIso)],
      tokenLiquidityByMint: { [MINT_BONK]: 150 },
      nowMs: NOW_MS,
    });

    expect(s1.originalWalletPerformance.realizedPnlPct).toBe(120);
    expect(s1.simulatedCopyPerformance.executionMode).toBe("PAPER");
    expect(s1.simulatedCopyPerformance.realizedPnlSol).toBeCloseTo(1.45, 4);
    expect(s1.rankingCategory).toBe("Top Performing");

    const ranked = rankMonitoredTraders([s1], {
      previousCategoriesByTraderId: { t1: "Consistent" },
    });
    expect(ranked[0].rank).toBe(1);
    expect(ranked[0].rankingChangeReason).toContain('Moved from "Consistent" to "Top Performing"');
  });

  test("6. Performance deterioration detector ignores a single losing trade but flags sustained deterioration", () => {
    const engine = new TraderScoringEngine();
    const freshIso = new Date(NOW_MS - 1_800_000).toISOString();

    // Single losing trade -> must NOT trigger loss_streak_increase
    const oneLossPos = makeClosedPositions([0.2, 0.3, 0.25, -0.05], "t-ok", WALLET_A);
    const okScore = engine.evaluateTrader({
      trader: makeTrader("t-ok", "SteadyTrader"),
      wallets: [makeWallet("w1", "t-ok", WALLET_A)],
      events: makeEvents(15, "w1"),
      signals: [],
      positions: oneLossPos,
      performance: [],
      checkpoints: [makeCheckpoint("t-ok", WALLET_A, true, freshIso)],
      nowMs: NOW_MS,
    });
    const okWarnings = detectPerformanceChanges(okScore, {
      closedPositions: oneLossPos,
      events: makeEvents(15, "w1"),
      nowMs: NOW_MS,
    });
    expect(okWarnings.some((w) => w.alertType === "loss_streak_increase")).toBe(false);

    // Sustained 4-trade loss streak + repeated rejections -> MUST flag
    const badPos = makeClosedPositions([0.3, -0.4, -0.5, -0.6, -0.7], "t-bad", WALLET_B);
    const badEvents = makeEvents(12, "w2");
    const badSignals: CopySignalRow[] = badEvents.slice(0, 5).map((e, i) => ({
      id: `sig_${i}`,
      owner_id: "u1",
      trader_event_id: e.id,
      decision: i < 4 ? "rejected" : "executed_paper",
      rejection_reason: i < 4 ? "Slippage too high" : null,
      recommended_size_sol: 0.5,
      created_at: freshIso,
    }));
    const badScore = engine.evaluateTrader({
      trader: makeTrader("t-bad", "DeterioratingTrader"),
      wallets: [makeWallet("w2", "t-bad", WALLET_B)],
      events: badEvents,
      signals: badSignals,
      positions: badPos,
      performance: [],
      checkpoints: [makeCheckpoint("t-bad", WALLET_B, true, freshIso)],
      nowMs: NOW_MS,
    });
    const badWarnings = detectPerformanceChanges(badScore, {
      closedPositions: badPos,
      events: badEvents,
      nowMs: NOW_MS,
    });
    expect(badWarnings.some((w) => w.alertType === "loss_streak_increase")).toBe(true);
    expect(badWarnings.some((w) => w.alertType === "repeated_rejections")).toBe(true);
  });

  test("7. Per-trader copy defaults OFF, supports pause/manual resume, and global risk limits ALWAYS override individual settings", async () => {
    const cfgDefault = createDefaultTraderCopyConfig("t1");
    expect(cfgDefault.copyEnabled).toBe(false);

    // Attempt to exceed global limits via individual trader settings
    const aggressiveCfg = setTraderCopyEnabledExplicitly(
      {
        ...cfgDefault,
        maxExposurePct: 80, // exceeds global 25%
        maxOpenPositions: 40, // exceeds global 8
        maxSlippageBps: 1500, // exceeds global 300
        minLiquiditySol: 2, // below global 25
        individualRiskLimitPct: 20, // exceeds global 5%
      },
      true,
    );

    const effective = resolveEffectiveTraderLimits(aggressiveCfg, DEFAULT_RISK_SETTINGS);
    expect(effective.canCopy).toBe(true);
    expect(effective.effectiveMaxExposurePct).toBe(DEFAULT_RISK_SETTINGS.maxExposurePerTraderPct);
    expect(effective.effectiveMaxOpenPositions).toBe(DEFAULT_RISK_SETTINGS.maxOpenPositions);
    expect(effective.effectiveMaxSlippageBps).toBe(DEFAULT_RISK_SETTINGS.maxSlippageBps);
    expect(effective.effectiveMinLiquiditySol).toBe(DEFAULT_RISK_SETTINGS.minLiquiditySol);
    expect(effective.effectiveRiskPerTradePct).toBe(DEFAULT_RISK_SETTINGS.riskPerTradePct);
    expect(effective.clampedByGlobalLimits.length).toBe(5);

    // Pause & manual resume
    const paused = pauseTraderCopying(aggressiveCfg, "Drawdown review");
    expect(resolveEffectiveTraderLimits(paused, DEFAULT_RISK_SETTINGS).canCopy).toBe(false);
    const resumed = resumeTraderCopyingManually(paused);
    expect(resolveEffectiveTraderLimits(resumed, DEFAULT_RISK_SETTINGS).canCopy).toBe(true);

    // Enforce inside CopyTradingEngine + verify duplicate event prevention
    const copyEngine = new CopyTradingEngine({ startingCapitalSol: 25 });
    copyEngine.setMonitoredWallets([
      { traderId: "t1", traderName: "Alpha", walletAddress: WALLET_A, verified: true, active: true },
    ]);
    copyEngine.setTraderCopyConfigs([paused]);

    const buyEvent: NormalizedTraderActivityEvent = {
      txSignature: "sig-p7-buy-1",
      walletAddress: WALLET_A,
      traderId: "t1",
      slot: 300_000_001,
      blockTime: Math.floor(NOW_MS / 1000),
      detectedAt: new Date(NOW_MS).toISOString(),
      classification: "BUY",
      confidence: 0.95,
      tokenMint: MINT_BONK,
      tokenSymbol: "BONK",
      tokenAmount: 1000,
      solAmount: 1,
      primarySource: "solana_rpc",
      secondarySources: [],
      finality: "finalized",
      verificationStatus: "verified_onchain",
      providerMetadata: {
        referencePriceSol: 0.001,
        liquiditySol: 120,
        tokenVerified: true,
        scamFlagged: false,
      },
      rawMetadata: { priceSol: 0.001, liquiditySol: 120 },
    };

    // Paused trader is blocked
    const pausedRes = await copyEngine.processEvents([buyEvent]);
    expect(pausedRes[0].outcome).toBe("REJECTED_RISK");

    // Resume manually -> executes paper buy, and replaying same signature is skipped as duplicate
    copyEngine.setTraderCopyConfigs([resumed]);
    const resumedEvent = { ...buyEvent, txSignature: "sig-p7-buy-2" };
    const execRes = await copyEngine.processEvents([resumedEvent]);
    expect(execRes[0].outcome).toBe("EXECUTED_PAPER_BUY");

    const dupRes = await copyEngine.processEvents([resumedEvent]);
    expect(dupRes[0].outcome).toBe("SKIPPED_DUPLICATE");
  });

  test("8. Paper allocation optimizer separates suggested vs actual allocation and respects global/individual caps & overlap", () => {
    const engine = new TraderScoringEngine();
    const freshIso = new Date(NOW_MS - 1_800_000).toISOString();

    const makeGoodScore = (id: string, name: string, addr: string) =>
      engine.evaluateTrader({
        trader: makeTrader(id, name),
        wallets: [makeWallet(`w_${id}`, id, addr)],
        events: makeEvents(28, `w_${id}`),
        signals: [],
        positions: makeClosedPositions([0.3, 0.25, 0.2, 0.3, 0.15], id, addr),
        performance: [
          {
            id: `p_${id}`,
            owner_id: "u1",
            trader_id: id,
            window_label: "30d",
            realized_pnl_pct: 90,
            winrate_pct: 75,
            total_trades: 28,
            volume_sol: 200,
            computed_at: freshIso,
          },
        ],
        checkpoints: [makeCheckpoint(id, addr, true, freshIso)],
        tokenLiquidityByMint: { [MINT_BONK]: 150 },
        nowMs: NOW_MS,
      });

    const sA = makeGoodScore("tA", "TraderA", WALLET_A);
    const sB = makeGoodScore("tB", "TraderB", WALLET_B);

    const openOverlap: BotPositionRow[] = [
      { ...makeClosedPositions([0], "tA", WALLET_A, MINT_BONK)[0], status: "open", closed_at: null, size_sol: 2 },
      { ...makeClosedPositions([0], "tB", WALLET_B, MINT_BONK)[0], status: "open", closed_at: null, size_sol: 1 },
    ];

    const plan = computePaperAllocationPlan({
      scores: [sA, sB],
      copyConfigsByTraderId: {
        tA: setTraderCopyEnabledExplicitly(createDefaultTraderCopyConfig("tA"), true),
        tB: createDefaultTraderCopyConfig("tB"), // remains OFF
      },
      openPositions: openOverlap,
      totalPaperCapitalSol: 20,
      globalRiskSettings: DEFAULT_RISK_SETTINGS,
    });

    expect(plan.executionMode).toBe("PAPER");
    expect(plan.totalSuggestedPct).toBeLessThanOrEqual(80);
    for (const rec of plan.recommendations) {
      expect(rec.suggestedAllocationPct).toBeLessThanOrEqual(15); // individual cap 15% < global 25%
      expect(rec.overlapPenaltyApplied).toBe(true);
    }
    const recB = plan.recommendations.find((r) => r.traderId === "tB")!;
    expect(recB.copyEnabled).toBe(false); // Optimizer NEVER auto-activates copying
    expect(recB.actualAllocationSol).toBe(1);
    expect(recB.suggestedAllocationSol).not.toBe(recB.actualAllocationSol);
  });

  test("9. Chronological strategy validation enforces train/test split, realistic fees/slippage, and zero look-ahead bias", () => {
    const samples: HistoricalPaperTradeSample[] = [];
    for (let i = 0; i < 16; i++) {
      const isGoodTrader = i % 2 === 0;
      const opened = new Date(NOW_MS - (20 - i) * 86_400_000).toISOString();
      const closed = new Date(NOW_MS - (20 - i) * 86_400_000 + 3_600_000).toISOString();
      samples.push({
        id: `h_${i}`,
        traderId: isGoodTrader ? "t-good" : "t-bad",
        tokenMint: isGoodTrader ? MINT_BONK : MINT_WIF,
        openedAt: opened,
        closedAt: closed,
        sizeSol: 1,
        grossReturnPct: isGoodTrader ? 12 : -10,
        feeSol: 0.002,
        slippageBps: 50,
        liquiditySol: 100,
      });
    }

    const report = runChronologicalStrategyValidation(samples, {
      trainFraction: 0.5,
      startingCapitalSol: 20,
      minLiquiditySol: 25,
    });

    expect(report.lookAheadBiasFree).toBe(true);
    expect(report.trainSampleSize).toBe(8);
    expect(report.testSampleSize).toBe(8);
    expect(report.dataCoveragePct).toBe(100);
    expect(report.optimizedTest.totalFeesAndSlippageSol).toBeGreaterThan(0);
    // Out-of-sample optimizer selects only t-good -> outperforms mixed baseline
    expect(report.optimizedTest.netReturnPct).toBeGreaterThan(report.baselineTest.netReturnPct);
    expect(report.disclaimer).toContain("never guarantee future performance");

    // Verify look-ahead invariance: altering future test trades must NOT change train metrics
    const mutatedFuture = samples.map((s, idx) =>
      idx >= 8 ? { ...s, grossReturnPct: -90 } : s,
    );
    const reportMutated = runChronologicalStrategyValidation(mutatedFuture, {
      trainFraction: 0.5,
      startingCapitalSol: 20,
      minLiquiditySol: 25,
    });
    expect(reportMutated.optimizedTrain).toEqual(report.optimizedTrain);
  });

  test("10. Phase 7 database persistence & recovery works end-to-end via FaveloDatabaseRepository", async () => {
    const { client } = makeInMemorySupabaseMock();
    const repo = new FaveloDatabaseRepository(client, "u1");

    const cfgRes = await repo.saveTraderScoringConfig({
      version: "v1.0.0",
      weights: { profitability: 20 },
      minSampleSize: 10,
      highConfidenceSampleSize: 25,
      staleAfterHours: 72,
    });
    expect(cfgRes.ok).toBe(true);

    const histRes = await repo.recordTraderScoreHistory({
      traderId: "t1",
      configVersion: "v1.0.0",
      overallScore: 78.5,
      rankingCategory: "Top Performing",
      confidenceLevel: "HIGH",
      confidenceScore: 88,
      sampleSize: 30,
      dataCoveragePct: 100,
      metricScores: {},
      positiveFactors: ["Strong PnL"],
      negativeFactors: [],
      dataQualityWarnings: [],
      walletPerformanceSummary: { realizedPnlPct: 120 },
      copyPerformanceSummary: { realizedPnlSol: 1.45 },
    });
    expect(histRes.ok).toBe(true);

    const copyRes = await repo.upsertTraderCopySettings({
      traderId: "t1",
      copyEnabled: true,
      isPaused: false,
      pauseReason: null,
      positionSizeMultiplier: 1.0,
      maxExposurePct: 15,
      maxOpenPositions: 3,
      maxSlippageBps: 250,
      minLiquiditySol: 30,
      individualRiskLimitPct: 3,
      activatedByUserAt: new Date(NOW_MS).toISOString(),
    });
    expect(copyRes.ok).toBe(true);

    const allocRes = await repo.recordAllocationRecommendation({
      totalPaperCapitalSol: 25,
      totalSuggestedSol: 10,
      totalActualSol: 2,
      recommendations: [],
      constraintsApplied: ["Global cap enforced"],
    });
    expect(allocRes.ok).toBe(true);

    const alertRes = await repo.recordPerformanceChangeAlert({
      traderId: "t1",
      alertType: "drawdown_spike",
      severity: "warn",
      title: "Drawdown elevated",
      explanation: "Paper drawdown exceeded 18%",
      metricsSnapshot: { maxDrawdownPct: 19.5 },
    });
    expect(alertRes.ok).toBe(true);

    const evalRes = await repo.recordStrategyEvaluationRun({
      configVersion: "v1.0.0",
      trainSampleSize: 8,
      testSampleSize: 8,
      dataCoveragePct: 100,
      lookAheadBiasFree: true,
      optimizedReturnPct: 14.2,
      baselineReturnPct: 1.1,
      optimizedMaxDrawdownPct: 3.4,
      baselineMaxDrawdownPct: 9.8,
      overfittingRisk: "LOW",
      summary: {},
    });
    expect(evalRes.ok).toBe(true);

    // Recovery read-back
    const loadedCopy = await repo.listTraderCopySettings();
    const loadedHist = await repo.listTraderScoreHistory();
    const loadedAlerts = await repo.listPerformanceChangeAlerts();
    const loadedRuns = await repo.listStrategyEvaluationRuns();

    expect(loadedCopy.ok && loadedCopy.data.length).toBe(1);
    expect(loadedHist.ok && loadedHist.data.length).toBe(1);
    expect(loadedAlerts.ok && loadedAlerts.data.length).toBe(1);
    expect(loadedRuns.ok && loadedRuns.data.length).toBe(1);
  });
});
