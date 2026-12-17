import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vite-plus/test";
import { RUNTIME_CONFIG, assertPaperTradingOnly } from "../src/config/runtime";
import { PumpFunDeveloperApiAdapter } from "../src/modules/adapters/pumpfun";
import {
  SolanaRpcAdapter,
  parseSolanaTransactionForWallet,
} from "../src/modules/adapters/solana-rpc";
import {
  FaveloDatabaseRepository,
  buildTraderEventIdempotencyKey,
} from "../src/modules/database";
import {
  TraderActivityEngine,
  WRAPPED_SOL_MINT,
  classifySolanaTransaction,
  reconcileTransactionSources,
} from "../src/modules/trader-activity";
import { ALLOWED_READONLY_SOLANA_RPC_METHODS } from "../worker/index";

const WALLET_1 = "So11111111111111111111111111111111111111112";
const WALLET_2 = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MINT_BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const MINT_WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";

function makeRawTx(opts: {
  slot?: number;
  blockTime?: number;
  err?: unknown;
  preSolLamports: number;
  postSolLamports: number;
  fee?: number;
  preTokens?: Array<{ mint: string; amount: number; decimals?: number }>;
  postTokens?: Array<{ mint: string; amount: number; decimals?: number }>;
}) {
  return {
    slot: opts.slot ?? 300_000_123,
    blockTime: opts.blockTime ?? 1_765_700_000,
    transaction: {
      message: {
        accountKeys: [WALLET_1, "11111111111111111111111111111111"],
      },
    },
    meta: {
      err: opts.err ?? null,
      fee: opts.fee ?? 5000,
      preBalances: [opts.preSolLamports, 1_000_000],
      postBalances: [opts.postSolLamports, 1_000_000],
      preTokenBalances: (opts.preTokens ?? []).map((t) => ({
        owner: WALLET_1,
        mint: t.mint,
        uiTokenAmount: { uiAmount: t.amount, decimals: t.decimals ?? 6 },
      })),
      postTokenBalances: (opts.postTokens ?? []).map((t) => ({
        owner: WALLET_1,
        mint: t.mint,
        uiTokenAmount: { uiAmount: t.amount, decimals: t.decimals ?? 6 },
      })),
    },
  };
}

function urlToString(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Phase 3 — Pump.fun Official v1 API Adapter", () => {
  test("never claims available before a real authenticated request succeeds and parses X-RateLimit + caching", async () => {
    const requestedUrls: string[] = [];
    const adapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "pf_live_test_key",
      cacheTtlMs: 30_000,
      fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
        requestedUrls.push(urlToString(input));
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers["Authorization"]).toBe("Bearer pf_live_test_key");
        return new Response(
          JSON.stringify({
            entries: [
              { address: WALLET_1, username: "TopSol", pnlSol: 42.5, volumeSol: 500, tradeCount: 28 },
            ],
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "X-RateLimit-Limit": "120",
              "X-RateLimit-Remaining": "119",
              "X-RateLimit-Reset": "1765700060",
            },
          },
        );
      }) as typeof fetch,
    });

    // Must start unverified, NOT available
    expect(adapter.getStatus().availability).toBe("unverified");

    const first = await adapter.getLeaderboard(10, "daily");
    expect(first.ok).toBe(true);
    expect(first.cached).toBe(false);
    expect(first.data?.[0]?.username).toBe("TopSol");
    expect(first.rateLimit?.remaining).toBe(119);
    expect(requestedUrls[0]).toBe("https://api.pump.fun/v1/pnl-leaderboard?period=daily&limit=10");
    expect(adapter.getStatus().availability).toBe("available");

    // Second identical call should hit response cache
    const second = await adapter.getLeaderboard(10, "daily");
    expect(second.ok).toBe(true);
    expect(second.cached).toBe(true);
    expect(requestedUrls.length).toBe(1);
  });

  test("supports official POST /users/batch and paginated /user-trades/{id}", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const adapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "pf_live_test_key",
      cacheTtlMs: 0,
      fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlToString(input);
        calls.push({ url, method: init?.method ?? "GET" });
        if (url.endsWith("/users/batch")) {
          return new Response(
            JSON.stringify([{ address: WALLET_1, username: "BatchUser", followers: 55 }]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            trades: [
              {
                signature: "sig-pf-1",
                slot: 300_000_200,
                timestamp: "2026-12-14T00:00:00Z",
                mint: MINT_BONK,
                symbol: "BONK",
                side: "BUY",
                solAmount: 1.25,
                tokenAmount: 50000,
              },
            ],
            nextCursor: "cursor-page-2",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const batch = await adapter.getProfilesBatch([WALLET_1]);
    expect(batch.ok).toBe(true);
    expect(batch.data?.[0]?.username).toBe("BatchUser");

    const page = await adapter.getWalletTradeHistoryPage(WALLET_1, { limit: 25, cursor: "c1" });
    expect(page.ok).toBe(true);
    expect(page.data?.nextCursor).toBe("cursor-page-2");
    expect(page.data?.trades[0]?.txSignature).toBe("sig-pf-1");
    expect(calls[0]).toEqual({ url: "https://api.pump.fun/v1/users/batch", method: "POST" });
  });
});

describe("Phase 3 — Solana RPC Adapter & Conservative Transaction Classification", () => {
  test("blocks non-read-only Solana RPC methods (zero transaction execution)", async () => {
    const rpc = new SolanaRpcAdapter({ endpoint: "https://api.mainnet-beta.solana.com" });
    const blocked = await rpc.rpcCall("sendTransaction", ["fake"], (r) => r);
    expect(blocked.ok).toBe(false);
    expect(blocked.error?.code).toBe("FORBIDDEN_METHOD");
    expect(ALLOWED_READONLY_SOLANA_RPC_METHODS.has("sendTransaction")).toBe(false);
    expect(ALLOWED_READONLY_SOLANA_RPC_METHODS.has("getTransaction")).toBe(true);
  });

  test("handles Solana RPC HTTP 429 Retry-After and provider outages safely", async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const rpc = new SolanaRpcAdapter({
      maxRetries: 1,
      baseBackoffMs: 25,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      fetchFn: (async () => {
        attempts += 1;
        if (attempts === 1) {
          return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "1" } });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 310_000_000 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
    });

    const health = await rpc.checkHealth();
    expect(health.ok).toBe(true);
    expect(health.data?.slot).toBe(310_000_000);
    expect(sleeps).toEqual([1000]);
  });

  test("classifies BUY, SELL, PARTIAL_SELL, and UNKNOWN conservatively with finality confidence", () => {
    // 1. Finalized BUY (spent 2 SOL, received 1000 BONK)
    const buyRaw = makeRawTx({
      preSolLamports: 10_000_000_000,
      postSolLamports: 7_999_995_000, // -2 SOL - 5000 fee
      preTokens: [{ mint: MINT_BONK, amount: 0 }],
      postTokens: [{ mint: MINT_BONK, amount: 1000 }],
    });
    const buyTx = parseSolanaTransactionForWallet(buyRaw, "sig-buy", WALLET_1, "finalized")!;
    const buyEvent = classifySolanaTransaction(buyTx, "trader-1");
    expect(buyEvent.classification).toBe("BUY");
    expect(buyEvent.finality).toBe("finalized");
    expect(buyEvent.confidence).toBe(0.95);
    expect(buyEvent.solAmount).toBeCloseTo(2, 4);
    expect(buyEvent.tokenAmount).toBe(1000);

    // 2. Provisional confirmed BUY gets lower confidence
    const provBuyTx = parseSolanaTransactionForWallet(buyRaw, "sig-buy-prov", WALLET_1, "confirmed")!;
    const provBuyEvent = classifySolanaTransaction(provBuyTx, "trader-1");
    expect(provBuyEvent.classification).toBe("BUY");
    expect(provBuyEvent.confidence).toBe(0.65);

    // 3. PARTIAL_SELL (sold 400 of 1000 BONK = 40%, received 1.2 SOL)
    const partialRaw = makeRawTx({
      preSolLamports: 5_000_000_000,
      postSolLamports: 6_199_995_000,
      preTokens: [{ mint: MINT_BONK, amount: 1000 }],
      postTokens: [{ mint: MINT_BONK, amount: 600 }],
    });
    const partialTx = parseSolanaTransactionForWallet(partialRaw, "sig-partial", WALLET_1, "finalized")!;
    const partialEvent = classifySolanaTransaction(partialTx, "trader-1");
    expect(partialEvent.classification).toBe("PARTIAL_SELL");
    expect(partialEvent.partialSellPct).toBe(40);
    expect(partialEvent.solAmount).toBeCloseTo(1.2, 4);

    // 4. Full SELL (sold remaining 600 BONK to 0, received 1.8 WSOL)
    const fullSellRaw = makeRawTx({
      preSolLamports: 5_000_000_000,
      postSolLamports: 4_999_995_000,
      preTokens: [
        { mint: MINT_BONK, amount: 600 },
        { mint: WRAPPED_SOL_MINT, amount: 0 },
      ],
      postTokens: [
        { mint: MINT_BONK, amount: 0 },
        { mint: WRAPPED_SOL_MINT, amount: 1.8 },
      ],
    });
    const fullSellTx = parseSolanaTransactionForWallet(fullSellRaw, "sig-sell", WALLET_1, "finalized")!;
    const fullSellEvent = classifySolanaTransaction(fullSellTx, "trader-1");
    expect(fullSellEvent.classification).toBe("SELL");
    expect(fullSellEvent.partialSellPct).toBe(100);

    // 5. UNKNOWN: pure SOL transfer (no token delta)
    const transferRaw = makeRawTx({
      preSolLamports: 5_000_000_000,
      postSolLamports: 3_999_995_000,
    });
    const transferTx = parseSolanaTransactionForWallet(transferRaw, "sig-sol", WALLET_1, "finalized")!;
    expect(classifySolanaTransaction(transferTx, "trader-1").classification).toBe("UNKNOWN");

    // 6. UNKNOWN: failed transaction
    const failedRaw = makeRawTx({
      err: { InstructionError: [0, "Custom"] },
      preSolLamports: 5_000_000_000,
      postSolLamports: 4_999_995_000,
      preTokens: [{ mint: MINT_BONK, amount: 0 }],
      postTokens: [{ mint: MINT_BONK, amount: 500 }],
    });
    const failedTx = parseSolanaTransactionForWallet(failedRaw, "sig-fail", WALLET_1, "finalized")!;
    expect(classifySolanaTransaction(failedTx, "trader-1").classification).toBe("UNKNOWN");

    // 7. UNKNOWN: multi-token ambiguous swap
    const multiRaw = makeRawTx({
      preSolLamports: 5_000_000_000,
      postSolLamports: 4_999_995_000,
      preTokens: [
        { mint: MINT_BONK, amount: 500 },
        { mint: MINT_WIF, amount: 0 },
      ],
      postTokens: [
        { mint: MINT_BONK, amount: 0 },
        { mint: MINT_WIF, amount: 10 },
      ],
    });
    const multiTx = parseSolanaTransactionForWallet(multiRaw, "sig-multi", WALLET_1, "finalized")!;
    expect(classifySolanaTransaction(multiTx, "trader-1").classification).toBe("UNKNOWN");
  });

  test("reconciles cross-source events by signature, prefers on-chain deltas, and records discrepancies", () => {
    const buyRaw = makeRawTx({
      preSolLamports: 10_000_000_000,
      postSolLamports: 7_999_995_000,
      preTokens: [{ mint: MINT_BONK, amount: 0 }],
      postTokens: [{ mint: MINT_BONK, amount: 1000 }],
    });
    const onChain = classifySolanaTransaction(
      parseSolanaTransactionForWallet(buyRaw, "sig-match", WALLET_1, "finalized")!,
      "trader-1",
    );

    const reconciled = reconcileTransactionSources(
      onChain,
      {
        txSignature: "sig-match",
        slot: 300_000_123,
        timestamp: "2026-12-14T00:00:00Z",
        mint: MINT_BONK,
        symbol: "BONK",
        side: "BUY",
        solAmount: 2.5, // >5% discrepancy vs on-chain 2.0 SOL
        tokenAmount: 1000,
      },
      "trader-1",
      WALLET_1,
    )!;

    expect(reconciled.primarySource).toBe("solana-rpc");
    expect(reconciled.sources).toEqual(["solana-rpc", "pumpfun"]);
    expect(reconciled.solAmount).toBeCloseTo(2, 4); // kept verified on-chain amount
    expect(reconciled.tokenSymbol).toBe("BONK");
    expect(reconciled.discrepancies.length).toBe(1);
    expect(reconciled.discrepancies[0]).toContain("variance >5%");
  });
});

describe("Phase 3 — Backfill Pagination, Duplicate Prevention, Checkpoint Recovery & Persistence", () => {
  test("prevents duplicate signatures, paginates historical backfill, and recovers from checkpoints", async () => {
    const buyRaw = makeRawTx({
      preSolLamports: 10_000_000_000,
      postSolLamports: 8_999_995_000,
      preTokens: [{ mint: MINT_BONK, amount: 0 }],
      postTokens: [{ mint: MINT_BONK, amount: 500 }],
    });

    const rpc = new SolanaRpcAdapter({
      sleepFn: async () => {},
      fetchFn: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const bodyText = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(bodyText) as { method: string; params: unknown[] };
        if (body.method === "getSignaturesForAddress") {
          const opts = (body.params[1] ?? {}) as { before?: string; until?: string };
          if (!opts.before) {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                result: [
                  { signature: "sig-3", slot: 303, blockTime: 1_765_700_030, confirmationStatus: "finalized", err: null },
                  { signature: "sig-2", slot: 302, blockTime: 1_765_700_020, confirmationStatus: "finalized", err: null },
                ],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          // Page 2 (shorter than pageSize => backfillCompleted = true)
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              result: [
                { signature: "sig-1", slot: 301, blockTime: 1_765_700_010, confirmationStatus: "finalized", err: null },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 3, result: buyRaw }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
    });

    const engine = new TraderActivityEngine(rpc, { sleepFn: async () => {} });
    const backfill = await engine.backfillWalletHistory(WALLET_1, "trader-1", {
      pageSize: 2,
      maxPages: 3,
      delayBetweenRequestsMs: 0,
    });
    expect(backfill.ok).toBe(true);
    expect(backfill.pagesFetched).toBe(2);
    expect(backfill.newEvents.length).toBe(3);
    expect(backfill.checkpoint.backfillCompleted).toBe(true);
    expect(backfill.checkpoint.backfillCursor).toBe("sig-1");

    // Calling backfill again does NOT re-download history
    const repeat = await engine.backfillWalletHistory(WALLET_1, "trader-1");
    expect(repeat.pagesFetched).toBe(0);

    // Simulate restart recovery with persisted checkpoint & known signatures
    const recoveredEngine = new TraderActivityEngine(rpc, {
      initialCheckpoints: [backfill.checkpoint],
      knownSignatures: ["sig-3", "sig-2", "sig-1"],
    });
    const inc = await recoveredEngine.syncWalletIncremental(WALLET_1, "trader-1");
    expect(inc.ok).toBe(true);
    expect(inc.newEvents.length).toBe(0);
    expect(inc.duplicatesSkipped).toBe(2);
  });

  test("persists checkpoints via repository, audits migration 0006, and enforces PAPER_ONLY", async () => {
    assertPaperTradingOnly();
    expect(RUNTIME_CONFIG.tradingMode).toBe("PAPER_ONLY");
    expect(RUNTIME_CONFIG.liveTradingEnabled).toBe(false);

    const savedRows: Record<string, unknown>[] = [];
    const mockClient = {
      from(table: string) {
        return {
          upsert(row: Record<string, unknown>) {
            savedRows.push({ table, ...row });
            return {
              select() {
                return {
                  async single() {
                    return { data: { id: "cp-1", ...row }, error: null };
                  },
                };
              },
            };
          },
          select() {
            return {
              eq() {
                return {
                  async order() {
                    return { data: savedRows, error: null };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const repo = new FaveloDatabaseRepository(mockClient, "owner-p3");
    const saved = await repo.saveWalletSyncCheckpoint({
      traderId: "trader-1",
      walletAddress: WALLET_1,
      lastSignature: "sig-3",
      backfillCursor: "sig-1",
      backfillCompleted: true,
      lastSlot: 303,
      lastSyncedAt: "2026-12-14T00:00:00Z",
      totalEventsIngested: 3,
      consecutiveFailures: 0,
      lastError: null,
    });
    expect(saved.ok).toBe(true);

    const listed = await repo.listWalletSyncCheckpoints();
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.data.length).toBe(1);
    }

    // Migration 0006 security & Postgres best-practices audit (all 5 findings)
    const rawSql = readFileSync(
      "supabase/migrations/0006_phase3_activity_and_checkpoints.sql",
      "utf8",
    );
    const sql = rawSql
      .split("\n")
      .filter((line: string) => !line.trim().startsWith("--"))
      .join("\n");
    expect(sql).toMatch(/ENABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    expect(sql).toMatch(
      /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.wallet_sync_checkpoints\s+FROM\s+PUBLIC,\s*anon/i,
    );
    expect(sql).toMatch(
      /idx_trader_events_owner_wallet_tx_sig_unique[\s\S]*?ON\s+public\.trader_events\s*\(owner_id,\s*trader_wallet_id,\s*tx_signature\)/i,
    );
    expect(sql).toMatch(/RAISE\s+EXCEPTION/i);
    expect(sql).not.toMatch(/DELETE\s+FROM\s+public\.trader_events/i);
    expect(sql).toMatch(
      /idx_wallet_sync_checkpoints_trader_id[\s\S]*?ON\s+public\.wallet_sync_checkpoints\s*\(trader_id\)/i,
    );
    expect(sql).toMatch(/USING\s*\(\(SELECT\s+auth\.uid\(\)\)\s*=\s*owner_id\)/i);
    expect(sql).toMatch(/WITH\s+CHECK\s*\(\(SELECT\s+auth\.uid\(\)\)\s*=\s*owner_id\)/i);
    expect(sql).toMatch(/CHECK\s*\(char_length\(wallet_address\)\s+BETWEEN\s+32\s+AND\s+44\)/i);
    expect(sql).not.toMatch(/GRANT[\s\S]*?TO\s+anon\b/i);
    expect(sql).not.toMatch(/DISABLE\s+ROW\s+LEVEL\s+SECURITY/i);
  });

  test("allows different tracked wallets to record the same txSignature while blocking same-wallet duplicates", async () => {
    // 1. TraderActivityEngine: Wallet 1 and Wallet 2 in the same transaction signature
    const sharedSig = "sig-shared-multiwallet-999";
    const multiWalletTx = {
      slot: 305_000_000,
      blockTime: 1_765_700_500,
      transaction: {
        message: {
          accountKeys: [WALLET_1, WALLET_2],
        },
      },
      meta: {
        err: null,
        fee: 5000,
        preBalances: [10_000_000_000, 5_000_000_000],
        postBalances: [8_999_995_000, 6_000_000_000],
        preTokenBalances: [
          { owner: WALLET_1, mint: MINT_BONK, uiTokenAmount: { uiAmount: 0, decimals: 6 } },
          { owner: WALLET_2, mint: MINT_BONK, uiTokenAmount: { uiAmount: 500, decimals: 6 } },
        ],
        postTokenBalances: [
          { owner: WALLET_1, mint: MINT_BONK, uiTokenAmount: { uiAmount: 500, decimals: 6 } },
          { owner: WALLET_2, mint: MINT_BONK, uiTokenAmount: { uiAmount: 0, decimals: 6 } },
        ],
      },
    };

    const rpc = new SolanaRpcAdapter({
      sleepFn: async () => {},
      fetchFn: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const bodyText = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(bodyText) as { method: string };
        if (body.method === "getSignaturesForAddress") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: [
                {
                  signature: sharedSig,
                  slot: 305_000_000,
                  blockTime: 1_765_700_500,
                  confirmationStatus: "finalized",
                  err: null,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: multiWalletTx }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
    });

    const engine = new TraderActivityEngine(rpc, { sleepFn: async () => {} });
    const w1First = await engine.syncWalletIncremental(WALLET_1, "trader-1");
    expect(w1First.ok).toBe(true);
    expect(w1First.newEvents.length).toBe(1);
    expect(w1First.newEvents[0]?.classification).toBe("BUY");

    // Different tracked wallet in the SAME txSignature MUST be recorded
    const w2First = await engine.syncWalletIncremental(WALLET_2, "trader-2");
    expect(w2First.ok).toBe(true);
    expect(w2First.newEvents.length).toBe(1);
    expect(w2First.newEvents[0]?.classification).toBe("SELL");

    // Same wallet seeing the same txSignature again MUST be skipped as duplicate
    const w1Duplicate = await engine.syncWalletIncremental(WALLET_1, "trader-1");
    expect(w1Duplicate.ok).toBe(true);
    expect(w1Duplicate.newEvents.length).toBe(0);
    expect(w1Duplicate.duplicatesSkipped).toBe(1);

    // 2. FaveloDatabaseRepository: enforces (owner_id, trader_wallet_id, tx_signature) uniqueness
    const uniqueTriples = new Set<string>();
    const uniqueIdempotencyKeys = new Set<string>();
    const mockClient = {
      from(_table: string) {
        return {
          insert(row: Record<string, unknown>) {
            const triple = `${String(row["owner_id"])}:${String(row["trader_wallet_id"])}:${String(row["tx_signature"])}`;
            const idem = String(row["idempotency_key"]);
            const isDup = uniqueTriples.has(triple) || uniqueIdempotencyKeys.has(idem);
            if (!isDup) {
              uniqueTriples.add(triple);
              uniqueIdempotencyKeys.add(idem);
            }
            return {
              select() {
                return {
                  async single() {
                    if (isDup) {
                      return {
                        data: null,
                        error: { code: "23505", message: "duplicate key value violates unique constraint" },
                      };
                    }
                    return { data: { id: `ev-${uniqueTriples.size}`, ...row }, error: null };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const repo = new FaveloDatabaseRepository(mockClient, "owner-p3");
    const key1 = buildTraderEventIdempotencyKey("solana-rpc", "wallet-row-1", sharedSig);
    const key2 = buildTraderEventIdempotencyKey("solana-rpc", "wallet-row-2", sharedSig);
    expect(key1).not.toBe(key2);

    const ins1 = await repo.recordTraderEvent({
      traderWalletId: "wallet-row-1",
      sourceAdapter: "solana-rpc",
      txSignature: sharedSig,
      slot: 305_000_000,
      tokenMint: MINT_BONK,
      side: "BUY",
      amountSol: 1,
      classification: "BUY",
      confidence: 0.95,
      finality: "finalized",
    });
    expect(ins1.ok).toBe(true);
    if (ins1.ok) expect(ins1.duplicate).toBeUndefined();

    // Second wallet, SAME txSignature -> succeeds
    const ins2 = await repo.recordTraderEvent({
      traderWalletId: "wallet-row-2",
      sourceAdapter: "solana-rpc",
      txSignature: sharedSig,
      slot: 305_000_000,
      tokenMint: MINT_BONK,
      side: "SELL",
      amountSol: 1,
      classification: "SELL",
      confidence: 0.95,
      finality: "finalized",
    });
    expect(ins2.ok).toBe(true);
    if (ins2.ok) expect(ins2.duplicate).toBeUndefined();

    // First wallet, SAME txSignature again (even with a different idempotencyKey) -> blocked as duplicate
    const insDup = await repo.recordTraderEvent({
      traderWalletId: "wallet-row-1",
      sourceAdapter: "solana-rpc",
      idempotencyKey: "different-idem-key-same-wallet-tx",
      txSignature: sharedSig,
      slot: 305_000_000,
      tokenMint: MINT_BONK,
      side: "BUY",
      amountSol: 1,
    });
    expect(insDup.ok).toBe(true);
    if (insDup.ok) {
      expect(insDup.duplicate).toBe(true);
      expect(insDup.data).toBeNull();
    }
  });
});
