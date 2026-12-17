import { describe, expect, test } from "vite-plus/test";
import { RUNTIME_CONFIG, assertPaperTradingOnly } from "../src/config/runtime";
import {
  computePaperPerformanceAnalytics,
  computeTraderPerformanceAnalytics,
  formatHoldingDuration,
} from "../src/modules/analytics";
import { CopyTradingEngine } from "../src/modules/copy-trading";
import type {
  BotPositionRow,
  CopySignalRow,
  TrackedTraderRow,
  TraderEventRow,
  TraderPerformanceRow,
  TraderWalletRow,
} from "../src/modules/database";
import {
  NOTIFICATION_CATEGORY_META,
  NotificationCenter,
  type NotificationCategory,
} from "../src/modules/notifications";
import {
  CircuitBreaker,
  ReliabilityMonitor,
  retryWithExponentialBackoff,
} from "../src/modules/reliability";
import type { NormalizedTraderActivityEvent } from "../src/modules/trader-activity";

const VALID_WALLET = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const VALID_MINT = "So11111111111111111111111111111111111111112";

function makePosition(overrides: Partial<BotPositionRow>): BotPositionRow {
  return {
    id: overrides.id ?? "pos-1",
    owner_id: "user-1",
    execution_mode: "PAPER",
    token_mint: overrides.token_mint ?? VALID_MINT,
    token_symbol: overrides.token_symbol ?? "BONK",
    size_sol: overrides.size_sol ?? 1.0,
    initial_size_sol: overrides.initial_size_sol ?? overrides.size_sol ?? 1.0,
    token_quantity: overrides.token_quantity ?? 100,
    entry_price_sol: overrides.entry_price_sol ?? 0.01,
    current_price_sol: overrides.current_price_sol ?? 0.01,
    exit_price_sol: overrides.exit_price_sol ?? null,
    realized_pnl_sol: overrides.realized_pnl_sol ?? 0,
    status: overrides.status ?? "closed",
    source_trader_id: overrides.source_trader_id ?? "trader-1",
    source_trader_name: overrides.source_trader_name ?? "AlphaWhale",
    source_wallet_address: overrides.source_wallet_address ?? VALID_WALLET,
    source_tx_signature: overrides.source_tx_signature ?? "sig-1",
    opened_at: overrides.opened_at ?? "2026-12-10T10:00:00.000Z",
    closed_at: overrides.closed_at ?? "2026-12-10T11:00:00.000Z",
    is_simulated: true,
    ...overrides,
  };
}

function makeActivityEvent(
  txSignature: string,
  classification: "BUY" | "SELL" = "BUY",
): NormalizedTraderActivityEvent {
  return {
    txSignature,
    walletAddress: VALID_WALLET,
    traderId: "trader-1",
    slot: 300_000_000,
    blockTime: Math.floor(Date.now() / 1000),
    detectedAt: new Date().toISOString(),
    classification,
    tokenMint: VALID_MINT,
    tokenSymbol: "BONK",
    tokenAmount: 1000,
    solAmount: 0.5,
    primarySource: "solana_rpc",
    secondarySources: [],
    finality: "finalized",
    verificationStatus: "verified_onchain",
    rawMetadata: { priceSol: 0.0005, liquiditySol: 120 },
  };
}

describe("Phase 6: Safety Locks, Reliability, Recovery, Analytics & Notifications", () => {
  test("1. Safety invariants remain strictly PAPER_ONLY and €0/month in Phase 6", () => {
    expect(RUNTIME_CONFIG.phase).toBeGreaterThanOrEqual(6);
    expect(RUNTIME_CONFIG.tradingMode).toBe("PAPER_ONLY");
    expect(RUNTIME_CONFIG.liveTradingEnabled).toBe(false);
    expect(RUNTIME_CONFIG.autoTradingEnabled).toBe(false);
    expect(RUNTIME_CONFIG.monthlyBudgetEur).toBe(0);
    expect(() => assertPaperTradingOnly()).not.toThrow();
  });

  test("2. Exponential-backoff retry handles temporary RPC timeouts and bounds delays", async () => {
    const delays: number[] = [];
    let attempts = 0;

    const recovered = await retryWithExponentialBackoff(
      async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("RPC timeout after 8000ms");
        return { slot: 481250000 };
      },
      {
        maxRetries: 3,
        baseDelayMs: 100,
        maxDelayMs: 1000,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(recovered.ok).toBe(true);
    expect(recovered.data?.slot).toBe(481250000);
    expect(recovered.attempts).toBe(3);
    expect(recovered.retriesUsed).toBe(2);
    expect(delays).toEqual([100, 200]);

    // Exhausted retries return structured failure
    const exhausted = await retryWithExponentialBackoff(
      async () => {
        throw new Error("Persistent RPC 503");
      },
      {
        maxRetries: 2,
        baseDelayMs: 50,
        sleepFn: async () => {},
      },
    );
    expect(exhausted.ok).toBe(false);
    expect(exhausted.attempts).toBe(3);
    expect(exhausted.error).toContain("Persistent RPC 503");
  });

  test("3. Circuit breaker trips OPEN on provider outage, transitions to HALF_OPEN, and recovers", () => {
    let now = 1_000_000;
    const cb = new CircuitBreaker({
      failureThreshold: 3,
      cooldownMs: 30_000,
      nowFn: () => now,
    });

    expect(cb.getState()).toBe("CLOSED");
    expect(cb.canExecute()).toBe(true);

    cb.recordFailure("RPC 503 #1");
    cb.recordFailure("RPC 503 #2");
    expect(cb.getState()).toBe("CLOSED");

    const trip = cb.recordFailure("RPC 503 #3");
    expect(trip.trippedOpen).toBe(true);
    expect(cb.getState()).toBe("OPEN");
    expect(cb.canExecute()).toBe(false);

    // Advance past cooldown -> HALF_OPEN
    now += 30_000;
    expect(cb.getState()).toBe("HALF_OPEN");
    expect(cb.canExecute()).toBe(true);

    // Successful probe closes the breaker
    const rec = cb.recordSuccess();
    expect(rec.recoveredFromOpen).toBe(true);
    expect(cb.getState()).toBe("CLOSED");
  });

  test("4. ReliabilityMonitor pauses new paper entries on critical RPC/DB outage and resolves on recovery", () => {
    let now = 1_700_000_000_000;
    const monitor = new ReliabilityMonitor({
      failureThreshold: 2,
      cooldownMs: 30_000,
      expectedIntervalMs: 60_000,
      nowFn: () => now,
    });

    // Simulate DB outage
    monitor.recordProviderProbe({
      provider: "supabase",
      status: "ERROR",
      latencyMs: null,
      errorMessage: "Connection refused",
    });
    const secondDbFail = monitor.recordProviderProbe({
      provider: "supabase",
      status: "ERROR",
      latencyMs: null,
      errorMessage: "Connection refused",
    });

    expect(secondDbFail.openedIncident?.severity).toBe("critical");
    expect(monitor.getSummary().shouldPauseNewEntries).toBe(true);
    expect(monitor.getSummary().pauseReason).toContain("Supabase circuit breaker OPEN");

    // DB recovers
    now += 35_000;
    const recovery = monitor.recordProviderProbe({
      provider: "supabase",
      status: "CONNECTED",
      latencyMs: 42,
    });

    expect(recovery.recoveredIncidents.length).toBeGreaterThanOrEqual(1);
    expect(monitor.getSummary().shouldPauseNewEntries).toBe(false);
    expect(monitor.getSummary().openIncidentsCount).toBe(0);
    expect(monitor.getSummary().recoveredIncidentsCount).toBeGreaterThanOrEqual(1);
  });

  test("5. Recovery after downtime detects missed cycles, prevents duplicate copy trades, and preserves STOP", async () => {
    let now = 1_700_000_000_000;
    const monitor = new ReliabilityMonitor({
      expectedIntervalMs: 60_000,
      nowFn: () => now,
    });

    const hb1 = monitor.recordHeartbeat({
      status: "ok",
      cycleDurationMs: 180,
      walletsSynced: 3,
      eventsIngested: 1,
    });
    expect(hb1.heartbeat.missedCycles).toBe(0);
    expect(hb1.missedCyclesIncident).toBeNull();

    // Simulate 5-minute hosting sleep/downtime
    now += 5 * 60_000;
    const hb2 = monitor.recordHeartbeat({
      status: "ok",
      cycleDurationMs: 240,
      walletsSynced: 3,
      eventsIngested: 2,
    });
    expect(hb2.heartbeat.missedCycles).toBe(4);
    expect(hb2.missedCyclesIncident).not.toBeNull();
    expect(monitor.getSummary().missedCyclesDetected).toBe(4);

    // Duplicate prevention during recovery + persisted STOP enforcement
    const engine = new CopyTradingEngine({ initialCapitalSol: 25 });
    engine.setMonitoredWallets([
      {
        traderId: "trader-1",
        traderName: "AlphaWhale",
        walletAddress: VALID_WALLET,
        verified: true,
        active: true,
      },
    ]);

    // Hydrate persisted position & persisted STOP=true as if restarting after downtime
    engine.hydrateFromPersistence({
      openPositions: [
        makePosition({
          id: "pos-persisted-1",
          status: "open",
          source_tx_signature: "sig-already-copied",
          closed_at: null,
        }),
      ],
      closedPositions: [],
      orders: [],
      systemSettings: {
        id: "sys-1",
        owner_id: "user-1",
        trading_mode: "PAPER_ONLY",
        live_trading_enabled: false,
        auto_trading_enabled: false,
        emergency_stop_active: true,
        emergency_paper_exit_enabled: false,
        last_processed_slot: 300_000_000,
        last_heartbeat_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });

    expect(engine.getStatus().emergencyStopped).toBe(true);

    // Replaying an already-copied signature must be skipped as duplicate
    const replayDuplicate = await engine.processEvents([makeActivityEvent("sig-already-copied", "BUY")]);
    expect(replayDuplicate[0]?.outcome).toBe("SKIPPED_DUPLICATE");

    // New buy event after recovery must STILL be halted because persisted STOP never silently resumes
    const newBuyUnderStop = await engine.processEvents([makeActivityEvent("sig-brand-new", "BUY")]);
    expect(newBuyUnderStop[0]?.outcome).toBe("HALTED_BY_STOP");
  });

  test("6. Paper-trading analytics accurately computes PnL, win rate, profit factor, drawdown, hold time, and N/A states", () => {
    // Insufficient data state (0 trades)
    const empty = computePaperPerformanceAnalytics([], { timeframe: "7D" });
    expect(empty.hasSufficientData).toBe(false);
    expect(empty.winRatePct).toBeNull();
    expect(empty.profitFactor).toBeNull();
    expect(empty.maxDrawdownPct).toBeNull();
    expect(empty.averageHoldingTimeMs).toBeNull();
    expect(empty.insufficientDataReason).toContain("No persisted paper trades");

    // Realistic mix of closed wins, closed loss, and open position
    const nowMs = Date.parse("2026-12-14T12:00:00.000Z");
    const positions: BotPositionRow[] = [
      makePosition({
        id: "p1",
        token_symbol: "BONK",
        token_mint: "mint-bonk",
        size_sol: 2,
        initial_size_sol: 2,
        realized_pnl_sol: 1.0,
        status: "closed",
        opened_at: "2026-12-13T10:00:00.000Z",
        closed_at: "2026-12-13T11:00:00.000Z", // 1h
      }),
      makePosition({
        id: "p2",
        token_symbol: "WIF",
        token_mint: "mint-wif",
        size_sol: 2,
        initial_size_sol: 2,
        realized_pnl_sol: -0.5,
        status: "closed",
        opened_at: "2026-12-13T12:00:00.000Z",
        closed_at: "2026-12-13T15:00:00.000Z", // 3h
      }),
      makePosition({
        id: "p3",
        token_symbol: "BONK",
        token_mint: "mint-bonk",
        size_sol: 1,
        initial_size_sol: 1,
        token_quantity: 100,
        entry_price_sol: 0.01,
        current_price_sol: 0.012, // +0.2 SOL unrealized
        realized_pnl_sol: 0,
        status: "open",
        opened_at: "2026-12-14T10:00:00.000Z",
        closed_at: null,
      }),
    ];

    const stats = computePaperPerformanceAnalytics(positions, {
      timeframe: "ALL",
      startingCapitalSol: 10,
      nowMs,
    });

    expect(stats.executionMode).toBe("PAPER");
    expect(stats.isSimulated).toBe(true);
    expect(stats.hasSufficientData).toBe(true);
    expect(stats.totalPaperTrades).toBe(3);
    expect(stats.openPositionsCount).toBe(1);
    expect(stats.closedPositionsCount).toBe(2);
    expect(stats.winRatePct).toBe(50);
    expect(stats.realizedPnlSol).toBeCloseTo(0.5, 5);
    expect(stats.unrealizedPnlSol).toBeCloseTo(0.2, 5);
    expect(stats.profitFactor).toBe(2); // 1.0 / 0.5
    expect(stats.averageProfitSol).toBe(1);
    expect(stats.averageLossSol).toBe(-0.5);
    // Peak equity after p1 = 11.0, after p2 = 10.5 -> DD = 0.5 / 11.0 = 4.55%
    expect(stats.maxDrawdownSol).toBeCloseTo(0.5, 5);
    expect(stats.maxDrawdownPct).toBeCloseTo(4.55, 2);
    // Avg hold time = (1h + 3h) / 2 = 2h = 7_200_000 ms
    expect(stats.averageHoldingTimeMs).toBe(7_200_000);
    expect(formatHoldingDuration(stats.averageHoldingTimeMs)).toBe("2h 0m");
    expect(stats.byToken).toHaveLength(2);
    expect(stats.equityCurve).toHaveLength(2);
  });

  test("7. Trader analytics strictly separates Original Wallet History from Simulated Copy Performance", () => {
    const traders: TrackedTraderRow[] = [
      {
        id: "t1",
        owner_id: "u1",
        display_name: "AlphaWhale",
        source: "pumpfun",
        is_active: true,
        notes: null,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
      },
    ];
    const wallets: TraderWalletRow[] = [
      {
        id: "w1",
        owner_id: "u1",
        trader_id: "t1",
        public_address: VALID_WALLET,
        chain: "solana",
        is_primary: true,
        created_at: "2026-12-01T00:00:00.000Z",
      },
    ];
    const events: TraderEventRow[] = [
      {
        id: "e1",
        owner_id: "u1",
        trader_wallet_id: "w1",
        source: "solana_rpc",
        tx_signature: "sig-1",
        side: "BUY",
        token_mint: VALID_MINT,
        token_symbol: "BONK",
        amount_sol: 1,
        token_amount: 100,
        idempotency_key: "k1",
        event_timestamp: "2026-12-13T10:00:00.000Z",
        created_at: "2026-12-13T10:00:00.000Z",
      },
      {
        id: "e2",
        owner_id: "u1",
        trader_wallet_id: "w1",
        source: "solana_rpc",
        tx_signature: "sig-2",
        side: "BUY",
        token_mint: VALID_MINT,
        token_symbol: "SCAM",
        amount_sol: 1,
        token_amount: 100,
        idempotency_key: "k2",
        event_timestamp: "2026-12-13T11:00:00.000Z",
        created_at: "2026-12-13T11:00:00.000Z",
      },
    ];
    const signals: CopySignalRow[] = [
      {
        id: "s1",
        owner_id: "u1",
        trader_event_id: "e1",
        decision: "executed_paper",
        rejection_reason: null,
        recommended_size_sol: 0.5,
        created_at: "2026-12-13T10:00:01.000Z",
      },
      {
        id: "s2",
        owner_id: "u1",
        trader_event_id: "e2",
        decision: "rejected",
        rejection_reason: "Anti-scam liquidity filter",
        recommended_size_sol: 0,
        created_at: "2026-12-13T11:00:01.000Z",
      },
    ];
    const positions: BotPositionRow[] = [
      makePosition({
        id: "p1",
        source_trader_id: "t1",
        source_wallet_address: VALID_WALLET,
        size_sol: 1,
        initial_size_sol: 1,
        realized_pnl_sol: 0.25,
        status: "closed",
      }),
      makePosition({
        id: "p2",
        source_trader_id: "t1",
        source_wallet_address: VALID_WALLET,
        size_sol: 2,
        initial_size_sol: 2,
        realized_pnl_sol: 0,
        status: "open",
        closed_at: null,
      }),
    ];
    const performance: TraderPerformanceRow[] = [
      {
        id: "perf1",
        owner_id: "u1",
        trader_id: "t1",
        window_label: "30d",
        realized_pnl_pct: 145.5,
        winrate_pct: 78.2,
        total_trades: 42,
        volume_sol: 310,
        computed_at: "2026-12-14T00:00:00.000Z",
      },
    ];

    const reports = computeTraderPerformanceAnalytics({
      traders,
      wallets,
      events,
      signals,
      positions,
      performance,
    });

    expect(reports).toHaveLength(1);
    const r = reports[0];
    expect(r.detectedTransactions).toBe(2);
    expect(r.acceptedCopySignals).toBe(1);
    expect(r.rejectedCopySignals).toBe(1);
    expect(r.rejectionReasons[0]).toEqual({ reason: "Anti-scam liquidity filter", count: 1 });
    // Strictly separate original wallet vs simulated copy metrics
    expect(r.originalWalletPerformance?.realizedPnlPct).toBe(145.5);
    expect(r.simulatedCopyPerformance.executionMode).toBe("PAPER");
    expect(r.simulatedCopyPerformance.realizedPaperPnlSol).toBe(0.25);
    expect(r.simulatedCopyPerformance.winRatePct).toBe(100);
    expect(r.simulatedCopyPerformance.riskContributionPct).toBe(100);
  });

  test("8. NotificationCenter supports all 8 internal alert categories with cooldown deduplication & read state", () => {
    let now = 1_700_000_000_000;
    const center = new NotificationCenter({ nowFn: () => now });

    const categories: NotificationCategory[] = [
      "provider_outage",
      "sync_failed",
      "db_error",
      "risk_limit",
      "paper_entry",
      "paper_exit",
      "system_recovery",
      "stop_activated",
    ];

    for (const cat of categories) {
      expect(NOTIFICATION_CATEGORY_META[cat]).toBeDefined();
      const item = center.notify({
        category: cat,
        severity: cat === "stop_activated" || cat === "db_error" ? "critical" : "info",
        title: `Event ${cat}`,
        message: `Details for ${cat}`,
        cooldownMs: 30_000,
      });
      expect(item).not.toBeNull();
    }

    expect(center.getAll()).toHaveLength(8);
    expect(center.getUnreadCount()).toBe(8);

    // Cooldown suppresses duplicate alert within 30s
    const dup = center.notify({
      category: "provider_outage",
      severity: "critical",
      title: "Event provider_outage",
      message: "Duplicate within cooldown",
      cooldownMs: 30_000,
    });
    expect(dup).toBeNull();

    // After cooldown expires, alert is emitted again
    now += 31_000;
    const afterCooldown = center.notify({
      category: "provider_outage",
      severity: "critical",
      title: "Event provider_outage",
      message: "New outage after cooldown",
      cooldownMs: 30_000,
    });
    expect(afterCooldown).not.toBeNull();

    // Mark read & mark all read
    const firstId = center.getAll()[0].id;
    expect(center.markRead(firstId)).toBe(true);
    expect(center.getUnreadCount()).toBe(8);
    expect(center.markAllRead()).toBe(8);
    expect(center.getUnreadCount()).toBe(0);
  });
});
