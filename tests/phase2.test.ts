import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vite-plus/test";
import { FomoUnverifiedStubAdapter } from "../src/modules/adapters/fomo";
import {
  PumpFunDeveloperApiAdapter,
  validatePumpFunProfile,
  validatePumpFunTrades,
} from "../src/modules/adapters/pumpfun";
import { FaveloDatabaseRepository } from "../src/modules/database";
import {
  computeTraderPerformance,
  rankTraders,
  scoreTrader,
  type AnalyzedClosedTrade,
} from "../src/modules/trader-analytics";
import { TraderDiscoveryEngine } from "../src/modules/trader-discovery";

const WALLET_A = "So11111111111111111111111111111111111111112";
const WALLET_B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WALLET_C = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

function makeTrades(pnls: number[]): AnalyzedClosedTrade[] {
  return pnls.map((pnl, idx) => ({
    realizedPnlSol: pnl,
    holdingDurationMinutes: 45 + idx,
    closedAt: new Date(Date.UTC(2026, 11, 1 + Math.floor(idx / 3), idx % 24, 0, 0)).toISOString(),
  }));
}

describe("Favelo Bot — Phase 2 Trader Discovery, Analytics & Adapters Tests", () => {
  test("Trader discovery prevents duplicate traders, duplicate wallets, and seed phrases", () => {
    const engine = new TraderDiscoveryEngine();

    const added = engine.addTrader({
      displayName: "SolAlpha",
      publicAddress: WALLET_A,
      dataSource: "manual",
      walletVerificationStatus: "verified",
    });
    expect(added.ok).toBe(true);

    // Duplicate trader name (case-insensitive)
    const dupTrader = engine.addTrader({
      displayName: "solalpha",
      publicAddress: WALLET_B,
      dataSource: "manual",
      walletVerificationStatus: "unverified",
    });
    expect(dupTrader.ok).toBe(false);
    expect(dupTrader.code).toBe("DUPLICATE_TRADER");

    // Duplicate wallet address
    const dupWallet = engine.addTrader({
      displayName: "DifferentName",
      publicAddress: WALLET_A,
      dataSource: "pumpfun",
      walletVerificationStatus: "unverified",
    });
    expect(dupWallet.ok).toBe(false);
    expect(dupWallet.code).toBe("DUPLICATE_WALLET");

    // Seed phrase blocked
    const seedAttempt = engine.addTrader({
      displayName: "BadWallet",
      publicAddress:
        "abandon ability able about above absent absorb abstract absurd abuse access accident",
      dataSource: "manual",
      walletVerificationStatus: "unverified",
    });
    expect(seedAttempt.ok).toBe(false);
    expect(seedAttempt.code).toBe("INVALID_WALLET");

    // Remove trader works cleanly
    const removed = engine.removeTrader(added.trader!.id);
    expect(removed.ok).toBe(true);
    expect(engine.listTraders().length).toBe(0);
  });

  test("Watchlist tracks verified vs. unverified associations and enforces 50-trader cap", () => {
    const engine = new TraderDiscoveryEngine([], { minTargetTraders: 2, maxWatchlistSize: 2 });

    engine.addTrader({
      displayName: "TraderOne",
      publicAddress: WALLET_A,
      dataSource: "manual",
      walletVerificationStatus: "verified",
    });
    engine.addTrader({
      displayName: "TraderTwo",
      publicAddress: WALLET_B,
      dataSource: "pumpfun",
      walletVerificationStatus: "unverified",
    });

    const summary = engine.getWatchlistSummary();
    expect(summary.count).toBe(2);
    expect(summary.verifiedWalletsCount).toBe(1);
    expect(summary.unverifiedWalletsCount).toBe(1);
    expect(summary.withinRecommendedRange).toBe(true);

    const overflow = engine.addTrader({
      displayName: "TraderThree",
      publicAddress: WALLET_C,
      dataSource: "manual",
      walletVerificationStatus: "unverified",
    });
    expect(overflow.ok).toBe(false);
    expect(overflow.code).toBe("WATCHLIST_FULL");
  });

  test("Pump.fun adapter rejects browser runtime, missing credentials, and invalid schemas", async () => {
    const missingCreds = new PumpFunDeveloperApiAdapter({ serverApiKey: null });
    const missingRes = await missingCreds.getLeaderboard();
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error?.code).toBe("MISSING_CREDENTIALS");
    expect(missingCreds.getStatus().availability).toBe("unconfigured");

    const browserBlocked = new PumpFunDeveloperApiAdapter({
      serverApiKey: "secret-should-not-run-in-browser",
      isBrowserRuntime: true,
    });
    const browserRes = await browserBlocked.getProfile(WALLET_A);
    expect(browserRes.ok).toBe(false);
    expect(browserRes.error?.code).toBe("FRONTEND_KEY_FORBIDDEN");

    // Schema validators reject malformed payloads
    expect(validatePumpFunProfile({ bad: true })).toBeNull();
    expect(validatePumpFunTrades([{ side: "INVALID" }])).toBeNull();
  });

  test("Pump.fun adapter handles HTTP 429 Retry-After backoff, 401/403/404, and 5xx outages", async () => {
    const sleptMs: number[] = [];
    let calls = 0;

    // 1. 429 followed by 200 recovery
    const rateLimitAdapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "test-server-key",
      maxRetries: 2,
      baseBackoffMs: 20,
      sleepFn: async (ms) => {
        sleptMs.push(ms);
      },
      fetchFn: (async () => {
        calls++;
        if (calls === 1) {
          return new Response("rate limited", {
            status: 429,
            headers: { "Retry-After": "1" },
          });
        }
        return new Response(
          JSON.stringify({ walletAddress: WALLET_A, username: "Alpha", followersCount: 120 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const recovered = await rateLimitAdapter.getProfile(WALLET_A);
    expect(recovered.ok).toBe(true);
    expect(recovered.data?.username).toBe("Alpha");
    expect(sleptMs).toEqual([1000]);
    expect(rateLimitAdapter.getStatus().availability).toBe("available");
    expect(rateLimitAdapter.getStatus().lastSuccessfulSyncAt).not.toBeNull();

    // 2. 401 Unauthorized does not retry
    let unauthCalls = 0;
    const unauthAdapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "bad-key",
      maxRetries: 2,
      sleepFn: async () => {},
      fetchFn: (async () => {
        unauthCalls++;
        return new Response("unauthorized", { status: 401 });
      }) as typeof fetch,
    });
    const unauthRes = await unauthAdapter.getLeaderboard();
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.error?.code).toBe("UNAUTHORIZED");
    expect(unauthCalls).toBe(1);

    // 3. Persistent 503 outage exhausts bounded retries
    let outageCalls = 0;
    const outageAdapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "test-server-key",
      maxRetries: 2,
      baseBackoffMs: 10,
      sleepFn: async () => {},
      fetchFn: (async () => {
        outageCalls++;
        return new Response("service unavailable", { status: 503 });
      }) as typeof fetch,
    });
    const outageRes = await outageAdapter.getWalletPositions(WALLET_A);
    expect(outageRes.ok).toBe(false);
    expect(outageRes.error?.code).toBe("SERVER_ERROR");
    expect(outageCalls).toBe(3); // initial + 2 retries
    expect(outageAdapter.getStatus().availability).toBe("unavailable");
  });

  test("FOMO adapter stays explicitly unverified and never fabricates signals", async () => {
    const fomo = new FomoUnverifiedStubAdapter();
    expect(fomo.status).toBe("unverified_stub");
    expect(fomo.monthlyCostEur).toBe(0);
    expect(fomo.getAssessment().integrationStatus).toBe("not_verified_do_not_enable");
    expect(await fomo.fetchRecentSignals()).toEqual([]);
  });

  test("Performance analytics separates realized vs. unrealized PnL and marks missing data unavailable", () => {
    const emptyMetrics = computeTraderPerformance({
      closedTrades: [],
      dataCoveragePct: null,
      observationWindowDays: null,
      lastUpdatedAt: null,
    });
    expect(emptyMetrics.realizedPnlSol).toBeNull();
    expect(emptyMetrics.unrealizedPnlSol).toBeNull();
    expect(emptyMetrics.winRatePct).toBeNull();
    expect(emptyMetrics.profitFactor).toBeNull();

    const metrics = computeTraderPerformance({
      closedTrades: makeTrades([2, 3, -1, 4, -2, 1.5]),
      openPositions: [{ sizeSol: 5, unrealizedPnlSol: null }], // no reliable live price
      dataCoveragePct: 88,
      observationWindowDays: 3,
      lastUpdatedAt: "2026-12-13T16:00:00Z",
    });

    expect(metrics.realizedPnlSol).toBe(7.5);
    expect(metrics.unrealizedPnlSol).toBeNull(); // strictly unavailable when price missing
    expect(metrics.hasReliableUnrealizedData).toBe(false);
    expect(metrics.winRatePct).toBeCloseTo(66.67, 1);
    expect(metrics.profitFactor).toBe(3.5);
    expect(metrics.tradesPerDay).toBe(2);
    expect(metrics.totalAnalyzedTrades).toBe(6);
  });

  test("Scoring & ranking prevents tiny-sample traders from outranking consistent traders", () => {
    // Trader A: tiny sample of 3 huge lucky trades
    const tinySampleMetrics = computeTraderPerformance({
      closedTrades: makeTrades([15, 20, 10]),
      dataCoveragePct: 95,
      observationWindowDays: 2,
      lastUpdatedAt: "2026-12-13T16:00:00Z",
    });
    const tinyScore = scoreTrader(tinySampleMetrics, { walletVerified: true });
    expect(tinyScore.classification).toBe("insufficient_sample");
    expect(tinyScore.score).toBeLessThanOrEqual(49);
    expect(tinyScore.explanations.some((e) => e.includes("Insufficient sample size"))).toBe(true);

    // Trader B: consistent 24-trade verified trader
    const consistentPnls = [
      1.5, 2.0, -0.8, 1.2, 1.8, -0.5, 2.2, 1.1, -0.9, 1.4, 2.1, -0.6, 1.7, 1.3, -0.7, 1.9, 1.6,
      -0.4, 2.0, 1.2, -0.8, 1.5, 1.8, 1.1,
    ];
    const consistentMetrics = computeTraderPerformance({
      closedTrades: makeTrades(consistentPnls),
      dataCoveragePct: 92,
      observationWindowDays: 12,
      lastUpdatedAt: "2026-12-13T16:00:00Z",
    });
    const verifiedScore = scoreTrader(consistentMetrics, { walletVerified: true });
    const unverifiedScore = scoreTrader(consistentMetrics, { walletVerified: false });

    expect(verifiedScore.classification).toBe("verified_strong");
    expect(verifiedScore.score).toBeGreaterThan(unverifiedScore.score);
    expect(unverifiedScore.explanations.some((e) => e.includes("unverified"))).toBe(true);

    const ranked = rankTraders([
      { traderId: "tiny", displayName: "Lucky3", metrics: tinySampleMetrics, scoreResult: tinyScore },
      {
        traderId: "consistent",
        displayName: "Steady24",
        metrics: consistentMetrics,
        scoreResult: verifiedScore,
      },
    ]);
    expect(ranked[0].traderId).toBe("consistent");
  });

  test("Database repository persists Phase 2 trader discovery, verification, and scores", async () => {
    const writes: Array<{ table: string; op: string; payload: Record<string, unknown> }> = [];
    const mockClient = {
      from(table: string) {
        let op = "select";
        let payload: Record<string, unknown> = {};
        const builder = {
          insert(row: Record<string, unknown>) {
            op = "insert";
            payload = row;
            return builder;
          },
          upsert(row: Record<string, unknown>) {
            op = "upsert";
            payload = row;
            return builder;
          },
          delete() {
            op = "delete";
            return builder;
          },
          eq() {
            return builder;
          },
          select() {
            return builder;
          },
          single: async () => {
            writes.push({ table, op, payload });
            return { data: { id: `${table}-1`, ...payload }, error: null };
          },
          then(resolve: (v: unknown) => void) {
            writes.push({ table, op, payload });
            return Promise.resolve({ data: null, error: null }).then(resolve);
          },
        };
        return builder;
      },
    } as unknown as SupabaseClient;

    const repo = new FaveloDatabaseRepository(mockClient, "owner-1");

    const trader = await repo.addTrackedTrader({
      displayName: "VerifiedWhale",
      discoverySource: "pumpfun",
      sourceHandle: "@whale",
    });
    expect(trader.ok).toBe(true);

    const wallet = await repo.addTraderWallet({
      traderId: "tracked_traders-1",
      publicAddress: WALLET_A,
      verificationStatus: "verified",
      verificationSource: "pumpfun",
    });
    expect(wallet.ok).toBe(true);

    const score = await repo.saveTraderScore({
      traderId: "tracked_traders-1",
      score: 78,
      classification: "verified_strong",
      breakdown: { profitability: 80 },
      explanations: ["Positive realized PnL."],
    });
    expect(score.ok).toBe(true);

    const del = await repo.removeTrackedTrader("tracked_traders-1");
    expect(del.ok).toBe(true);

    expect(writes.some((w) => w.table === "trader_scores" && w.op === "upsert")).toBe(true);
    expect(
      writes.some(
        (w) => w.table === "trader_wallets" && w.payload["verification_status"] === "verified",
      ),
    ).toBe(true);
  });
});
