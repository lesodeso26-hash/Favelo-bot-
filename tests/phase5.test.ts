import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vite-plus/test";
import { RUNTIME_CONFIG, assertPaperTradingOnly } from "../src/config/runtime";
import {
  CopyTradingEngine,
  buildCopyActionIdempotencyKey,
} from "../src/modules/copy-trading";
import {
  FaveloDatabaseRepository,
  type BotOrderRow,
  type BotPositionRow,
} from "../src/modules/database";
import { simulatePaperExecution } from "../src/modules/order-execution";
import { DEFAULT_RISK_SETTINGS } from "../src/modules/risk-management";
import type { NormalizedTraderActivityEvent } from "../src/modules/trader-activity";

const WALLET_A = "So11111111111111111111111111111111111111112";
const WALLET_B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MINT_BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const MINT_WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const MINT_POPCAT = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";

function makeEvent(
  overrides: Partial<NormalizedTraderActivityEvent> = {},
): NormalizedTraderActivityEvent {
  return {
    txSignature: "sig_phase5_default_001",
    traderId: "trader-alpha",
    walletAddress: WALLET_A,
    slot: 320_000_001,
    blockTimestamp: "2026-12-14T03:00:00Z",
    detectedAt: "2026-12-14T03:00:01Z",
    detectionDelayMs: 1000,
    classification: "BUY",
    confidence: 0.95,
    classificationReason: "Finalized on-chain swap",
    finality: "finalized",
    tokenMint: MINT_BONK,
    tokenSymbol: "BONK",
    solAmount: 2.0,
    tokenAmount: 20_000, // implied price = 0.0001 SOL
    partialSellPct: null,
    sources: ["solana-rpc"],
    primarySource: "solana-rpc",
    discrepancies: [],
    providerMetadata: {
      liquiditySol: 200,
      tokenVerified: true,
      scamFlagged: false,
      tokenName: "Bonk",
    },
    ...overrides,
  };
}

/**
 * In-memory Supabase mock supporting Phase 5 unique constraints on bot_positions & bot_orders
 * so we can test DB-backed idempotency, partial exits, closures, and full server restart recovery.
 */
function createInMemoryPersistenceMock() {
  const positions = new Map<string, BotPositionRow>();
  const orders = new Map<string, BotOrderRow>();
  const orderWalletTxKeys = new Set<string>();
  const posWalletTxKeys = new Set<string>();
  const logs: Array<Record<string, unknown>> = [];
  let seq = 0;

  const client = {
    from(table: string) {
      return {
        insert(row: Record<string, unknown>) {
          seq += 1;
          const id = `${table}_${seq}`;
          let dupError: { code: string; message: string } | null = null;

          if (table === "bot_positions") {
            const w = row["source_wallet_address"];
            const tx = row["source_tx_signature"];
            if (typeof w === "string" && typeof tx === "string") {
              const key = `${String(row["owner_id"])}:${w}:${tx}`;
              if (posWalletTxKeys.has(key)) {
                dupError = {
                  code: "23505",
                  message: "duplicate key value violates unique constraint uq_bot_positions_owner_wallet_source_tx",
                };
              } else {
                posWalletTxKeys.add(key);
              }
            }
            if (!dupError) {
              positions.set(id, {
                id,
                opened_at: new Date().toISOString(),
                closed_at: null,
                realized_pnl_sol: 0,
                ...(row as unknown as Omit<BotPositionRow, "id">),
              } as BotPositionRow);
            }
          } else if (table === "bot_orders") {
            const ik = String(row["idempotency_key"]);
            const w = row["source_wallet_address"];
            const tx = row["source_tx_signature"];
            const wtKey =
              typeof w === "string" && typeof tx === "string"
                ? `${String(row["owner_id"])}:${w}:${tx}`
                : null;

            if (orders.has(ik) || (wtKey && orderWalletTxKeys.has(wtKey))) {
              dupError = {
                code: "23505",
                message: "duplicate key value violates unique constraint bot_orders_idempotency_key_key",
              };
            } else {
              if (wtKey) orderWalletTxKeys.add(wtKey);
              orders.set(ik, {
                id,
                created_at: new Date().toISOString(),
                error_message: null,
                ...(row as unknown as Omit<BotOrderRow, "id">),
              } as BotOrderRow);
            }
          } else if (table === "execution_logs") {
            logs.push({ id, ...row });
          }

          return {
            select() {
              return {
                async single() {
                  if (dupError) return { data: null, error: dupError };
                  if (table === "bot_positions") {
                    return { data: positions.get(id) ?? null, error: null };
                  }
                  if (table === "bot_orders") {
                    return { data: orders.get(String(row["idempotency_key"])) ?? null, error: null };
                  }
                  return { data: { id, ...row }, error: null };
                },
              };
            },
          };
        },
        update(patch: Record<string, unknown>) {
          const filters: Record<string, unknown> = {};
          const builder = {
            eq(col: string, val: unknown) {
              filters[col] = val;
              return builder;
            },
            select() {
              return {
                async single() {
                  if (table === "bot_positions") {
                    const existing = positions.get(String(filters["id"]));
                    if (!existing) {
                      return { data: null, error: { code: "PGRST116", message: "Not found" } };
                    }
                    const updated = { ...existing, ...patch } as BotPositionRow;
                    positions.set(existing.id, updated);
                    return { data: updated, error: null };
                  }
                  return { data: null, error: null };
                },
              };
            },
          };
          return builder;
        },
        upsert(row: Record<string, unknown>) {
          return {
            select() {
              return {
                async single() {
                  return { data: { id: `${table}_upserted`, ...row }, error: null };
                },
              };
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;

  const repo = new FaveloDatabaseRepository(client, "owner-phase5");
  return { repo, positions, orders, logs };
}

describe("Phase 5 — Strict PAPER-ONLY Safety Locks", () => {
  test("liveTradingEnabled and autoTradingEnabled remain hard-locked false and LIVE orders are rejected", () => {
    assertPaperTradingOnly();
    expect(RUNTIME_CONFIG.tradingMode).toBe("PAPER_ONLY");
    expect(RUNTIME_CONFIG.liveTradingEnabled).toBe(false);
    expect(RUNTIME_CONFIG.autoTradingEnabled).toBe(false);

    const liveAttempt = simulatePaperExecution({
      idempotencyKey: "live-blocked",
      actionType: "BUY",
      side: "BUY",
      tokenMint: MINT_BONK,
      tokenSymbol: "BONK",
      mode: "LIVE",
      emergencyStopped: false,
      referencePriceSol: 0.0001,
      priceSource: "ONCHAIN_IMPLIED_ESTIMATE",
      sizeSol: 1,
      poolLiquiditySol: 500,
      maxSlippageBps: 300,
    });
    expect(liveAttempt.accepted).toBe(false);
    expect(liveAttempt.executionMode).toBe("PAPER");
    expect(liveAttempt.isSimulated).toBe(true);
    expect(liveAttempt.onChainTxSubmitted).toBe(false);
  });
});

describe("Phase 5 — BUY, PARTIAL_SELL, SELL & Realistic Paper Execution", () => {
  test("executes simulated BUY, PARTIAL_SELL (50%), and full SELL with slippage, fees, and realized PnL", async () => {
    const engine = new CopyTradingEngine({ startingCapitalSol: 20 });
    engine.registerMonitoredWallet({
      traderId: "trader-alpha",
      traderName: "Alpha Whale",
      walletAddress: WALLET_A,
      verified: true,
      active: true,
    });

    // 1. BUY event
    const buyAct = await engine.processEvent(
      makeEvent({ txSignature: "tx_buy_1", classification: "BUY" }),
    );
    expect(buyAct.outcome).toBe("EXECUTED_PAPER_BUY");
    expect(buyAct.isSimulated).toBe(true);
    expect(buyAct.fill?.executionMode).toBe("PAPER");
    expect(buyAct.fill?.onChainTxSubmitted).toBe(false);
    expect(buyAct.fill!.slippageBps).toBeGreaterThan(0);
    expect(buyAct.fill!.totalFeeSol).toBeGreaterThan(0);
    expect(buyAct.fill!.executedPriceSol).toBeGreaterThan(buyAct.fill!.referencePriceSol);
    expect(engine.getOpenPositions().length).toBe(1);

    const openAfterBuy = engine.getOpenPositions()[0]!;
    expect(openAfterBuy.sourceTraderName).toBe("Alpha Whale");
    expect(openAfterBuy.sourceTxSignature).toBe("tx_buy_1");
    const initialQty = openAfterBuy.tokenQuantity;

    // 2. PARTIAL_SELL (50% at 2x reference price = 0.0002 SOL)
    const partialAct = await engine.processEvent(
      makeEvent({
        txSignature: "tx_partial_1",
        slot: 320_000_005,
        classification: "PARTIAL_SELL",
        partialSellPct: 50,
        solAmount: 4.0,
        tokenAmount: 20_000, // implied price 0.0002 SOL
      }),
    );
    expect(partialAct.outcome).toBe("EXECUTED_PAPER_PARTIAL_SELL");
    expect(partialAct.fill!.realizedPnlSol).toBeGreaterThan(0);
    expect(engine.getOpenPositions().length).toBe(1);
    const openAfterPartial = engine.getOpenPositions()[0]!;
    expect(openAfterPartial.partialExitCount).toBe(1);
    expect(openAfterPartial.tokenQuantity).toBeCloseTo(initialQty * 0.5, 4);
    expect(openAfterPartial.realizedPnlSol).toBeGreaterThan(0);

    // 3. Full SELL of remaining 50%
    const sellAct = await engine.processEvent(
      makeEvent({
        txSignature: "tx_sell_1",
        slot: 320_000_010,
        classification: "SELL",
        solAmount: 4.0,
        tokenAmount: 20_000, // implied price 0.0002 SOL
      }),
    );
    expect(sellAct.outcome).toBe("EXECUTED_PAPER_SELL");
    expect(engine.getOpenPositions().length).toBe(0);
    expect(engine.getClosedPositions().length).toBe(1);
    const closed = engine.getClosedPositions()[0]!;
    expect(closed.status).toBe("closed");
    expect(closed.closeReason).toBe("copied_sell");
    expect(closed.realizedPnlSol).toBeGreaterThan(0);
    expect(engine.getStatus().realizedPnlSol).toBeCloseTo(closed.realizedPnlSol, 6);
  });

  test("strictly rejects UNKNOWN, unfinalized, low-confidence, unverified, and unmonitored events", async () => {
    const engine = new CopyTradingEngine({ startingCapitalSol: 20 });
    engine.registerMonitoredWallet({
      traderId: "trader-alpha",
      traderName: "Alpha",
      walletAddress: WALLET_A,
      verified: true,
      active: true,
    });
    engine.registerMonitoredWallet({
      traderId: "trader-unverified",
      traderName: "Unverified",
      walletAddress: WALLET_B,
      verified: false,
      active: true,
    });

    const unknownAct = await engine.processEvent(
      makeEvent({ txSignature: "tx_unk", classification: "UNKNOWN" }),
    );
    expect(unknownAct.outcome).toBe("REJECTED_UNVERIFIED_OR_UNKNOWN");

    const unfinalizedAct = await engine.processEvent(
      makeEvent({ txSignature: "tx_conf", finality: "confirmed" }),
    );
    expect(unfinalizedAct.outcome).toBe("REJECTED_UNVERIFIED_OR_UNKNOWN");

    const lowConfAct = await engine.processEvent(
      makeEvent({ txSignature: "tx_lowc", confidence: 0.25 }),
    );
    expect(lowConfAct.outcome).toBe("REJECTED_UNVERIFIED_OR_UNKNOWN");

    const unverifiedWalletAct = await engine.processEvent(
      makeEvent({ txSignature: "tx_unv_w", walletAddress: WALLET_B }),
    );
    expect(unverifiedWalletAct.outcome).toBe("REJECTED_UNVERIFIED_OR_UNKNOWN");

    const unmonitoredAct = await engine.processEvent(
      makeEvent({
        txSignature: "tx_unmon",
        walletAddress: "11111111111111111111111111111111",
      }),
    );
    expect(unmonitoredAct.outcome).toBe("SKIPPED_UNMONITORED_WALLET");
    expect(engine.getOpenPositions().length).toBe(0);
  });
});

describe("Phase 5 — Duplicate Protection, Liquidity, Slippage, Risk & Averaging Down", () => {
  test("enforces max one copy action per tx per monitored wallet while allowing two distinct wallets in same tx", async () => {
    const engine = new CopyTradingEngine({ startingCapitalSol: 40 });
    engine.setMonitoredWallets([
      {
        traderId: "t1",
        traderName: "Trader One",
        walletAddress: WALLET_A,
        verified: true,
        active: true,
      },
      {
        traderId: "t2",
        traderName: "Trader Two",
        walletAddress: WALLET_B,
        verified: true,
        active: true,
      },
    ]);

    const sharedTx = "tx_shared_multiwallet_999";
    const first = await engine.processEvent(
      makeEvent({ txSignature: sharedTx, walletAddress: WALLET_A, tokenMint: MINT_BONK }),
    );
    expect(first.outcome).toBe("EXECUTED_PAPER_BUY");

    // Duplicate same wallet + same tx -> SKIPPED_DUPLICATE
    const dup = await engine.processEvent(
      makeEvent({ txSignature: sharedTx, walletAddress: WALLET_A, tokenMint: MINT_BONK }),
    );
    expect(dup.outcome).toBe("SKIPPED_DUPLICATE");

    // Different wallet + same tx + different token -> allowed
    const secondWallet = await engine.processEvent(
      makeEvent({
        txSignature: sharedTx,
        walletAddress: WALLET_B,
        tokenMint: MINT_WIF,
        tokenSymbol: "WIF",
      }),
    );
    expect(secondWallet.outcome).toBe("EXECUTED_PAPER_BUY");
    expect(engine.getOpenPositions().length).toBe(2);
  });

  test("rejects insufficient liquidity, excessive slippage, automatic averaging down, max exposure per trader, and daily loss limit", async () => {
    const engine = new CopyTradingEngine({
      startingCapitalSol: 20,
      riskSettings: {
        ...DEFAULT_RISK_SETTINGS,
        riskPerTradePct: 5, // 1 SOL per trade
        maxPositionSizePct: 10,
        maxExposurePerTraderPct: 8, // 1.6 SOL max per trader -> 2nd trade (2.0 SOL) blocked
        minLiquiditySol: 50,
        maxSlippageBps: 150, // 1.5%
        dailyLossLimitPct: -5,
      },
    });
    engine.registerMonitoredWallet({
      traderId: "t1",
      traderName: "Trader One",
      walletAddress: WALLET_A,
      verified: true,
      active: true,
    });

    // 1. Insufficient liquidity (10 SOL < 50 SOL min)
    const lowLiq = await engine.processEvent(
      makeEvent({
        txSignature: "tx_low_liq",
        providerMetadata: { liquiditySol: 10, tokenVerified: true, scamFlagged: false },
      }),
    );
    expect(lowLiq.outcome).toBe("REJECTED_RISK");
    expect(lowLiq.reason).toContain("Insufficient token liquidity");

    // 2. Excessive slippage (liquidity 60 SOL passes min 50, but 1 SOL on 60 SOL pool => ~199 bps > 150 bps)
    const highSlip = await engine.processEvent(
      makeEvent({
        txSignature: "tx_high_slip",
        providerMetadata: { liquiditySol: 60, tokenVerified: true, scamFlagged: false },
      }),
    );
    expect(highSlip.outcome).toBe("REJECTED_SLIPPAGE");
    expect(highSlip.reason).toContain("slippage");

    // 3. Valid BUY succeeds (liquidity 500 SOL => ~55 bps)
    const goodBuy = await engine.processEvent(
      makeEvent({
        txSignature: "tx_good_buy",
        tokenMint: MINT_BONK,
        providerMetadata: { liquiditySol: 500, tokenVerified: true, scamFlagged: false },
      }),
    );
    expect(goodBuy.outcome).toBe("EXECUTED_PAPER_BUY");

    // 4. Never average down automatically on same token
    const avgDown = await engine.processEvent(
      makeEvent({
        txSignature: "tx_avg_down",
        tokenMint: MINT_BONK,
        providerMetadata: { liquiditySol: 500, tokenVerified: true, scamFlagged: false },
      }),
    );
    expect(avgDown.outcome).toBe("REJECTED_RISK");
    expect(avgDown.reason).toContain("averaging down");

    // 5. Max exposure per copied trader exceeded on a different token (1.0 + 1.0 = 2.0 SOL = 10% > 8%)
    const overExposed = await engine.processEvent(
      makeEvent({
        txSignature: "tx_over_exposed",
        tokenMint: MINT_WIF,
        tokenSymbol: "WIF",
        providerMetadata: { liquiditySol: 500, tokenVerified: true, scamFlagged: false },
      }),
    );
    expect(overExposed.outcome).toBe("REJECTED_RISK");
    expect(overExposed.reason).toContain("max exposure per trader");

    // 6. Daily loss limit triggered after realizing > 5% loss
    const heavyLossEngine = new CopyTradingEngine({
      startingCapitalSol: 20,
      riskSettings: { ...DEFAULT_RISK_SETTINGS, dailyLossLimitPct: -5 },
    });
    heavyLossEngine.registerMonitoredWallet({
      traderId: "t1",
      traderName: "Trader One",
      walletAddress: WALLET_A,
      verified: true,
      active: true,
    });
    heavyLossEngine.hydrateFromPersistence({
      openPositions: [],
      dailyRealizedPnlSol: -1.5, // -7.5% <= -5%
    });
    const blockedByDailyLoss = await heavyLossEngine.processEvent(
      makeEvent({
        txSignature: "tx_daily_loss",
        tokenMint: MINT_POPCAT,
        tokenSymbol: "POPCAT",
        providerMetadata: { liquiditySol: 500, tokenVerified: true, scamFlagged: false },
      }),
    );
    expect(blockedByDailyLoss.outcome).toBe("REJECTED_RISK");
    expect(blockedByDailyLoss.reason).toContain("Daily loss limit");
  });
});

describe("Phase 5 — STOP Control, Emergency Paper Exit, Provider Outages & Server Restart Recovery", () => {
  test("STOP halts new buys while keeping existing positions visible/managed; separate Emergency Paper Exit closes all when enabled", async () => {
    const engine = new CopyTradingEngine({ startingCapitalSol: 20 });
    engine.registerMonitoredWallet({
      traderId: "t1",
      traderName: "Alpha",
      walletAddress: WALLET_A,
      verified: true,
      active: true,
    });

    // Open one position before STOP
    const openAct = await engine.processEvent(
      makeEvent({ txSignature: "tx_pre_stop", tokenMint: MINT_BONK }),
    );
    expect(openAct.outcome).toBe("EXECUTED_PAPER_BUY");
    expect(engine.getOpenPositions().length).toBe(1);

    // Activate STOP
    engine.setEmergencyStop(true);
    const haltedBuy = await engine.processEvent(
      makeEvent({ txSignature: "tx_during_stop", tokenMint: MINT_WIF, tokenSymbol: "WIF" }),
    );
    expect(haltedBuy.outcome).toBe("HALTED_BY_STOP");
    // Existing position stays visible!
    expect(engine.getOpenPositions().length).toBe(1);

    // Emergency Paper Exit respects disabled config
    engine.setRiskSettings({ ...DEFAULT_RISK_SETTINGS, emergencyPaperExitEnabled: false });
    const disabledExit = await engine.executeEmergencyPaperExitAll("test disabled");
    expect(disabledExit[0]?.outcome).toBe("REJECTED_DISABLED");
    expect(engine.getOpenPositions().length).toBe(1);

    // Re-enable Emergency Paper Exit -> closes all open paper positions cleanly
    engine.setRiskSettings({ ...DEFAULT_RISK_SETTINGS, emergencyPaperExitEnabled: true });
    const exits = await engine.executeEmergencyPaperExitAll("operator emergency exit");
    expect(exits.length).toBe(1);
    expect(exits[0]?.outcome).toBe("EXECUTED_EMERGENCY_PAPER_EXIT");
    expect(engine.getOpenPositions().length).toBe(0);
    expect(engine.getClosedPositions().length).toBe(1);
    expect(engine.getClosedPositions()[0]?.closeReason).toBe("emergency_paper_exit");
  });

  test("pauses new paper BUY entries during provider outages and resumes once providers recover", async () => {
    const engine = new CopyTradingEngine({ startingCapitalSol: 20 });
    engine.registerMonitoredWallet({
      traderId: "t1",
      traderName: "Alpha",
      walletAddress: WALLET_A,
      verified: true,
      active: true,
    });

    engine.setProviderHealth({
      solanaRpcHealthy: false,
      marketDataHealthy: true,
      outageReason: "Solana RPC HTTP 503",
    });
    expect(engine.getStatus().pausedByProviderOutage).toBe(true);

    const pausedAct = await engine.processEvent(
      makeEvent({ txSignature: "tx_outage_1", tokenMint: MINT_BONK }),
    );
    expect(pausedAct.outcome).toBe("PAUSED_PROVIDER_OUTAGE");
    expect(engine.getOpenPositions().length).toBe(0);

    // Provider recovers -> new entry succeeds
    engine.setProviderHealth({ solanaRpcHealthy: true, marketDataHealthy: true, outageReason: null });
    const resumedAct = await engine.processEvent(
      makeEvent({ txSignature: "tx_recovered_1", tokenMint: MINT_BONK }),
    );
    expect(resumedAct.outcome).toBe("EXECUTED_PAPER_BUY");
    expect(engine.getOpenPositions().length).toBe(1);
  });

  test("persists positions & idempotency keys to Supabase, recovers cleanly after server restart with zero duplicates, and never silently clears STOP", async () => {
    const { repo, positions, orders } = createInMemoryPersistenceMock();

    // --- Server Instance 1 ---
    const engine1 = new CopyTradingEngine({ startingCapitalSol: 25, persistence: repo });
    engine1.registerMonitoredWallet({
      traderId: "t1",
      traderName: "Alpha",
      walletAddress: WALLET_A,
      verified: true,
      active: true,
    });

    const buyRes = await engine1.processEvent(
      makeEvent({ txSignature: "tx_persist_restart_1", tokenMint: MINT_BONK }),
    );
    expect(buyRes.outcome).toBe("EXECUTED_PAPER_BUY");
    expect(positions.size).toBe(1);
    expect(orders.size).toBe(1);

    // --- Simulated Server Restart: brand-new CopyTradingEngine instance hydrated from DB ---
    const engine2 = new CopyTradingEngine({ startingCapitalSol: 25, persistence: repo });
    engine2.registerMonitoredWallet({
      traderId: "t1",
      traderName: "Alpha",
      walletAddress: WALLET_A,
      verified: true,
      active: true,
    });

    const restored = engine2.hydrateFromPersistence({
      openPositions: Array.from(positions.values()).filter((p) => p.status === "open"),
      closedPositions: Array.from(positions.values()).filter((p) => p.status === "closed"),
      orders: Array.from(orders.values()),
      systemSettings: {
        id: "sys_1",
        owner_id: "owner-phase5",
        trading_mode: "PAPER_ONLY",
        live_trading_enabled: false,
        auto_trading_enabled: false,
        emergency_stop_active: true, // Previously STOPPED before restart!
        last_processed_slot: 320_000_001,
        last_heartbeat_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });

    expect(restored.restoredOpen).toBe(1);
    expect(restored.restoredIdempotencyKeys).toBeGreaterThanOrEqual(1);
    expect(engine2.isEmergencyStopped()).toBe(true); // MUST NOT silently resume!

    // Replaying the already-processed BUY tx after restart -> SKIPPED_DUPLICATE (zero duplicate positions)
    const replayDup = await engine2.processEvent(
      makeEvent({ txSignature: "tx_persist_restart_1", tokenMint: MINT_BONK }),
    );
    expect(replayDup.outcome).toBe("SKIPPED_DUPLICATE");
    expect(engine2.getOpenPositions().length).toBe(1);
    expect(positions.size).toBe(1);

    // New BUY while restored STOP is active -> HALTED_BY_STOP
    const blockedAfterRestart = await engine2.processEvent(
      makeEvent({ txSignature: "tx_after_restart_new", tokenMint: MINT_WIF, tokenSymbol: "WIF" }),
    );
    expect(blockedAfterRestart.outcome).toBe("HALTED_BY_STOP");
    expect(
      buildCopyActionIdempotencyKey(WALLET_A, "tx_persist_restart_1"),
    ).toBe(`paper_copy:${WALLET_A}:tx_persist_restart_1`);

    // Existing restored position can still be closed by copied SELL even while STOP is active
    const sellAfterRestart = await engine2.processEvent(
      makeEvent({
        txSignature: "tx_sell_after_restart",
        slot: 320_000_020,
        classification: "SELL",
        tokenMint: MINT_BONK,
        solAmount: 3.0,
        tokenAmount: 20_000,
      }),
    );
    expect(sellAfterRestart.outcome).toBe("EXECUTED_PAPER_SELL");
    expect(engine2.getOpenPositions().length).toBe(0);
    expect(engine2.getClosedPositions().length).toBe(1);
  });
});
