import { describe, expect, test } from "vite-plus/test";
import { assertPaperTradingOnly, RUNTIME_CONFIG } from "../src/config/runtime";
import { processPaperCopySignal } from "../src/modules/copy-trading";
import { DEMO_OPEN_POSITIONS } from "../src/modules/dashboard";
import { executePaperOrder } from "../src/modules/order-execution";
import { calculateUnrealizedPnlSol, closePaperPosition } from "../src/modules/position-management";
import { DEFAULT_RISK_SETTINGS, evaluateOrderRisk } from "../src/modules/risk-management";
import { EventDeduplicator, type RawTraderEvent } from "../src/modules/signal-processing";
import { assessTokenRisk } from "../src/modules/token-risk";
import { validateTrackedWalletAddress } from "../src/modules/wallet-tracking";
import { rejectSensitiveWalletInput } from "../src/modules/wallet-security";

describe("Favelo Bot — Phase 0 Safety & Core Module Tests", () => {
  test("runtime configuration enforces PAPER_ONLY and disables live trading", () => {
    expect(RUNTIME_CONFIG.tradingMode).toBe("PAPER_ONLY");
    expect(RUNTIME_CONFIG.liveTradingEnabled).toBe(false);
    expect(RUNTIME_CONFIG.monthlyBudgetEur).toBe(0);
    expect(() => assertPaperTradingOnly()).not.toThrow();
  });

  test("order execution unconditionally rejects LIVE orders and respects emergency STOP", () => {
    const liveAttempt = executePaperOrder({
      idempotencyKey: "sig-live-1",
      tokenSymbol: "$PEPEFROG",
      side: "BUY",
      sizeSol: 1,
      mode: "LIVE",
      emergencyStopped: false,
    });
    expect(liveAttempt.accepted).toBe(false);
    expect(liveAttempt.reason).toContain("disabled");

    const stoppedBuy = executePaperOrder({
      idempotencyKey: "sig-stop-1",
      tokenSymbol: "$PEPEFROG",
      side: "BUY",
      sizeSol: 1,
      mode: "PAPER",
      emergencyStopped: true,
    });
    expect(stoppedBuy.accepted).toBe(false);
    expect(stoppedBuy.reason).toContain("STOP");

    const paperBuy = executePaperOrder({
      idempotencyKey: "sig-paper-1",
      tokenSymbol: "$PEPEFROG",
      side: "BUY",
      sizeSol: 1,
      mode: "PAPER",
      emergencyStopped: false,
    });
    expect(paperBuy.accepted).toBe(true);
    expect(paperBuy.executionMode).toBe("PAPER");
  });

  test("wallet security rejects 12-word seed phrases and accepts valid public Solana addresses", () => {
    const seedPhrase =
      "abandon ability able about above absent absorb abstract absurd abuse access accident";
    expect(rejectSensitiveWalletInput(seedPhrase).allowed).toBe(false);
    expect(validateTrackedWalletAddress(seedPhrase).valid).toBe(false);

    const validSolanaPubKey = "So11111111111111111111111111111111111111112";
    expect(validateTrackedWalletAddress(validSolanaPubKey).valid).toBe(true);
  });

  test("signal deduplicator blocks duplicate events and tracks restart recovery slot", () => {
    const dedup = new EventDeduplicator();
    const ev: RawTraderEvent = {
      source: "pumpfun",
      txSignature: "5xTxSigExample123",
      walletAddress: "So11111111111111111111111111111111111111112",
      tokenMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      side: "BUY",
      slot: 312_000_120,
    };

    expect(dedup.shouldProcess(ev)).toBe(true);
    expect(dedup.shouldProcess(ev)).toBe(false);
    expect(dedup.getCheckpoint()).toEqual({
      processedCount: 1,
      lastProcessedSlot: 312_000_120,
    });
  });

  test("risk management enforces max open positions, position size, and scam filters", () => {
    const blocked = evaluateOrderRisk(
      {
        orderSizeSol: 20,
        walletBalanceSol: 100,
        currentOpenPositions: 8,
        dailyRealizedPnlPct: -25,
        tokenVerified: false,
        scamFlagged: true,
      },
      DEFAULT_RISK_SETTINGS,
    );

    expect(blocked.approved).toBe(false);
    expect(blocked.violations.length).toBeGreaterThanOrEqual(4);

    const approved = evaluateOrderRisk(
      {
        orderSizeSol: 4,
        walletBalanceSol: 100,
        currentOpenPositions: 3,
        dailyRealizedPnlPct: 2.5,
        tokenVerified: true,
        scamFlagged: false,
      },
      DEFAULT_RISK_SETTINGS,
    );
    expect(approved.approved).toBe(true);
  });

  test("token risk assessment flags active mint/freeze authorities as High risk", () => {
    const risky = assessTokenRisk({
      mintAuthorityRenounced: false,
      freezeAuthorityRenounced: false,
      top10HoldersPct: 65,
      liquiditySol: 12,
    });
    expect(risky.level).toBe("High");
    expect(risky.warnings.length).toBe(4);
  });

  test("position management calculates unrealized P/L and closes paper positions", () => {
    const initialUnrealized = calculateUnrealizedPnlSol(DEMO_OPEN_POSITIONS);
    expect(initialUnrealized).toBeGreaterThan(0);

    const result = closePaperPosition(DEMO_OPEN_POSITIONS, "pos-1");
    expect(result.closed?.symbol).toBe("$PEPEFROG");
    expect(result.remaining.length).toBe(DEMO_OPEN_POSITIONS.length - 1);
    expect(result.realizedDeltaSol).toBeGreaterThan(0);
  });

  test("copy-trading orchestrator processes a valid paper signal once and ignores replays", () => {
    const dedup = new EventDeduplicator();
    const ev: RawTraderEvent = {
      source: "demo",
      txSignature: "demoSig999",
      walletAddress: "So11111111111111111111111111111111111111112",
      tokenMint: "DemoMint11111111111111111111111111111111111",
      side: "BUY",
      slot: 400_000_001,
    };

    const first = processPaperCopySignal({
      event: ev,
      tokenSymbol: "$PEPEFROG",
      orderSizeSol: 2,
      walletBalanceSol: 100,
      currentOpenPositions: 2,
      dailyRealizedPnlPct: 1.5,
      tokenVerified: true,
      scamFlagged: false,
      emergencyStopped: false,
      riskSettings: DEFAULT_RISK_SETTINGS,
      deduplicator: dedup,
    });
    expect(first.processed).toBe(true);

    const replay = processPaperCopySignal({
      event: ev,
      tokenSymbol: "$PEPEFROG",
      orderSizeSol: 2,
      walletBalanceSol: 100,
      currentOpenPositions: 3,
      dailyRealizedPnlPct: 1.5,
      tokenVerified: true,
      scamFlagged: false,
      emergencyStopped: false,
      riskSettings: DEFAULT_RISK_SETTINGS,
      deduplicator: dedup,
    });
    expect(replay.processed).toBe(false);
    expect(replay.reason).toContain("Duplicate");
  });
});
