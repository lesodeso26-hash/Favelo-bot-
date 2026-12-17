import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vite-plus/test";
import { RUNTIME_CONFIG, assertPaperTradingOnly } from "../src/config/runtime";
import {
  FomoReadOnlyAdapter,
  extractVerifiedFomoWalletSignals,
  validateFomoSignals,
} from "../src/modules/adapters/fomo";
import { PumpFunDeveloperApiAdapter } from "../src/modules/adapters/pumpfun";
import { FaveloDatabaseRepository } from "../src/modules/database";
import { buildSystemStatusList } from "../src/modules/monitoring";
import {
  persistVerifiedActivityEvents,
  type NormalizedTraderActivityEvent,
} from "../src/modules/trader-activity";

const WALLET_1 = "So11111111111111111111111111111111111111112";
const WALLET_2 = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MINT_BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

describe("Phase 4 — Pump.fun Adapter Health, Timeouts, Rate Limits & Outages", () => {
  test("reports NOT_CONFIGURED when key missing and blocks browser runtime keys", async () => {
    const unconfigured = new PumpFunDeveloperApiAdapter({ serverApiKey: null });
    expect(unconfigured.getStatus().providerStatus).toBe("NOT_CONFIGURED");
    const health = await unconfigured.checkHealth();
    expect(health.ok).toBe(false);
    expect(health.error?.code).toBe("MISSING_CREDENTIALS");
    expect(unconfigured.getStatus().providerStatus).toBe("NOT_CONFIGURED");

    const browserBlocked = new PumpFunDeveloperApiAdapter({
      serverApiKey: "pf_live_should_never_run_in_browser",
      isBrowserRuntime: true,
    });
    const res = await browserBlocked.checkHealth();
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("FRONTEND_KEY_FORBIDDEN");
  });

  test("checkHealth transitions to CONNECTED on valid response and ERROR on invalid schema, 429, timeout, or 503 outage", async () => {
    // 1. Healthy authenticated response -> CONNECTED
    const okAdapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "pf_live_valid",
      fetchFn: (async () =>
        new Response(JSON.stringify({ entries: [{ address: WALLET_1, username: "Alpha" }] }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-RateLimit-Remaining": "118",
          },
        })) as typeof fetch,
    });
    const okHealth = await okAdapter.checkHealth();
    expect(okHealth.ok).toBe(true);
    expect(okAdapter.getStatus().providerStatus).toBe("CONNECTED");
    expect(okAdapter.getStatus().lastSuccessfulSyncAt).not.toBeNull();
    expect(okAdapter.getStatus().rateLimit.remaining).toBe(118);

    // 2. Invalid schema -> ERROR
    const badSchemaAdapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "pf_live_valid",
      maxRetries: 0,
      fetchFn: (async () =>
        new Response(JSON.stringify({ unexpected: "shape" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch,
    });
    const badRes = await badSchemaAdapter.checkHealth();
    expect(badRes.ok).toBe(false);
    expect(badRes.error?.code).toBe("INVALID_SCHEMA");
    expect(badSchemaAdapter.getStatus().providerStatus).toBe("ERROR");

    // 3. Rate limit HTTP 429 -> ERROR
    const rlAdapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "pf_live_valid",
      maxRetries: 1,
      baseBackoffMs: 10,
      sleepFn: async () => {},
      fetchFn: (async () =>
        new Response("Too Many Requests", {
          status: 429,
          headers: { "Retry-After": "1" },
        })) as typeof fetch,
    });
    const rlRes = await rlAdapter.checkHealth();
    expect(rlRes.ok).toBe(false);
    expect(rlRes.error?.code).toBe("RATE_LIMITED");
    expect(rlAdapter.getStatus().providerStatus).toBe("ERROR");

    // 4. Timeout (AbortError) -> TIMEOUT + ERROR
    const timeoutAdapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "pf_live_valid",
      maxRetries: 0,
      timeoutMs: 50,
      fetchFn: (async () => {
        const err = new Error("The operation was aborted.");
        err.name = "AbortError";
        throw err;
      }) as typeof fetch,
    });
    const timeoutRes = await timeoutAdapter.checkHealth();
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.error?.code).toBe("TIMEOUT");
    expect(timeoutAdapter.getStatus().providerStatus).toBe("ERROR");

    // 5. Outage HTTP 503 -> SERVER_ERROR + ERROR
    const outageAdapter = new PumpFunDeveloperApiAdapter({
      serverApiKey: "pf_live_valid",
      maxRetries: 0,
      fetchFn: (async () => new Response("Service Unavailable", { status: 503 })) as typeof fetch,
    });
    const outageRes = await outageAdapter.checkHealth();
    expect(outageRes.ok).toBe(false);
    expect(outageRes.error?.code).toBe("SERVER_ERROR");
    expect(outageAdapter.getStatus().providerStatus).toBe("ERROR");
  });
});

describe("Phase 4 — FOMO Read-Only Adapter & Wallet Mapping Verification", () => {
  test("stays DISABLED by default, reports NOT_CONFIGURED if enabled without credentials, and blocks browser keys", async () => {
    const disabled = new FomoReadOnlyAdapter();
    expect(disabled.getStatus().providerStatus).toBe("DISABLED");
    const resDisabled = await disabled.fetchRecentSignalsResult();
    expect(resDisabled.ok).toBe(false);
    expect(resDisabled.error?.code).toBe("PROVIDER_DISABLED");
    expect(await disabled.fetchRecentSignals()).toEqual([]);

    const missingCreds = new FomoReadOnlyAdapter({ enabled: true });
    expect(missingCreds.getStatus().providerStatus).toBe("NOT_CONFIGURED");
    const resMissing = await missingCreds.checkHealth();
    expect(resMissing.ok).toBe(false);
    expect(resMissing.error?.code).toBe("MISSING_CREDENTIALS");

    const browserBlocked = new FomoReadOnlyAdapter({
      enabled: true,
      baseUrl: "https://authorized.fomo.example",
      serverApiKey: "secret_key",
      isBrowserRuntime: true,
    });
    const resBrowser = await browserBlocked.checkHealth();
    expect(resBrowser.ok).toBe(false);
    expect(resBrowser.error?.code).toBe("FRONTEND_KEY_FORBIDDEN");
  });

  test("never assumes a FOMO handle identifies a Solana wallet and handles valid/invalid/429/outage responses", async () => {
    // Validate wallet-mapping guard directly
    const validated = validateFomoSignals({
      signals: [
        {
          id: "s1",
          handle: "@unverified_handle",
          walletAddress: WALLET_1,
          walletAssociationVerified: false, // Handle not verified -> MUST NOT count as verified wallet
          mint: MINT_BONK,
          side: "BUY",
          observedAt: "2026-12-14T02:00:00Z",
        },
        {
          id: "s2",
          handle: "@bad_wallet_handle",
          walletAddress: "not-a-valid-solana-key",
          walletAssociationVerified: true, // Invalid pubkey -> MUST NOT count as verified wallet
          mint: MINT_BONK,
          side: "BUY",
          observedAt: "2026-12-14T02:01:00Z",
        },
        {
          id: "s3",
          handle: "@verified_trader",
          walletAddress: WALLET_2,
          walletAssociationVerified: true,
          mint: MINT_BONK,
          side: "SELL",
          partialSellPct: 50,
          observedAt: "2026-12-14T02:02:00Z",
        },
      ],
    });
    expect(validated).not.toBeNull();
    expect(validated?.length).toBe(3);
    expect(validated?.[0]?.walletAssociationVerified).toBe(false);
    expect(validated?.[1]?.walletAssociationVerified).toBe(false);
    expect(validated?.[2]?.walletAssociationVerified).toBe(true);

    const verifiedOnly = extractVerifiedFomoWalletSignals(validated!);
    expect(verifiedOnly.length).toBe(1);
    expect(verifiedOnly[0]?.walletAddress).toBe(WALLET_2);

    // Connected adapter
    const connectedAdapter = new FomoReadOnlyAdapter({
      enabled: true,
      baseUrl: "https://authorized.fomo.example",
      serverApiKey: "fomo_live_test",
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            signals: [
              {
                id: "s3",
                handle: "@verified_trader",
                walletAddress: WALLET_2,
                walletAssociationVerified: true,
                mint: MINT_BONK,
                side: "BUY",
                observedAt: "2026-12-14T02:05:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
    });
    const health = await connectedAdapter.checkHealth();
    expect(health.ok).toBe(true);
    expect(connectedAdapter.getStatus().providerStatus).toBe("CONNECTED");
    expect(connectedAdapter.getStatus().lastSuccessfulSyncAt).not.toBeNull();

    // Invalid schema, 429, and outage -> ERROR
    const badSchema = new FomoReadOnlyAdapter({
      enabled: true,
      baseUrl: "https://authorized.fomo.example",
      serverApiKey: "fomo_live_test",
      maxRetries: 0,
      fetchFn: (async () =>
        new Response(JSON.stringify({ broken: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch,
    });
    expect((await badSchema.checkHealth()).error?.code).toBe("INVALID_SCHEMA");
    expect(badSchema.getStatus().providerStatus).toBe("ERROR");

    const rateLimited = new FomoReadOnlyAdapter({
      enabled: true,
      baseUrl: "https://authorized.fomo.example",
      serverApiKey: "fomo_live_test",
      maxRetries: 0,
      fetchFn: (async () =>
        new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "1" } })) as typeof fetch,
    });
    expect((await rateLimited.checkHealth()).error?.code).toBe("RATE_LIMITED");
    expect(rateLimited.getStatus().providerStatus).toBe("ERROR");

    const outage = new FomoReadOnlyAdapter({
      enabled: true,
      baseUrl: "https://authorized.fomo.example",
      serverApiKey: "fomo_live_test",
      maxRetries: 0,
      fetchFn: (async () => new Response("Down", { status: 503 })) as typeof fetch,
    });
    expect((await outage.checkHealth()).error?.code).toBe("SERVER_ERROR");
    expect(outage.getStatus().providerStatus).toBe("ERROR");
  });
});

describe("Phase 4 — Provider Status Monitoring & Verified Multi-Wallet Persistence", () => {
  test("displays CONNECTED / NOT CONFIGURED / DISABLED / ERROR with last sync time and enforces PAPER_ONLY", () => {
    assertPaperTradingOnly();
    expect(RUNTIME_CONFIG.tradingMode).toBe("PAPER_ONLY");
    expect(RUNTIME_CONFIG.liveTradingEnabled).toBe(false);

    const services = buildSystemStatusList(false, undefined, {
      pumpfunStatus: "CONNECTED",
      pumpfunRateLimitRemaining: 115,
      pumpfunLastSyncAt: "2026-12-14T02:15:00.000Z",
      fomoStatus: "DISABLED",
      fomoLastSyncAt: null,
      solanaRpcStatus: "ERROR",
      solanaRpcLatencyMs: null,
      solanaIsPublicDev: true,
      lastSuccessfulSyncAt: "2026-12-14T02:15:00.000Z",
      monitoredTradersCount: 4,
      successfulSyncs: 3,
      failedSyncs: 1,
      avgDetectionDelayMs: 420,
    });

    const pf = services.find((s) => s.id === "pumpfun");
    const fomo = services.find((s) => s.id === "fomo");
    const rpc = services.find((s) => s.id === "solana-rpc");
    expect(pf?.detail).toContain("CONNECTED");
    expect(pf?.detail).toContain("02:15Z");
    expect(fomo?.detail).toBe("DISABLED");
    expect(rpc?.detail).toBe("ERROR");
  });

  test("persists verified multi-wallet events via FaveloDatabaseRepository, blocks duplicates, and skips UNKNOWN", async () => {
    const triples = new Set<string>();
    const insertedRows: Record<string, unknown>[] = [];
    const mockClient = {
      from(_table: string) {
        return {
          insert(row: Record<string, unknown>) {
            const key = `${String(row["owner_id"])}:${String(row["trader_wallet_id"])}:${String(row["tx_signature"])}`;
            const isDup = triples.has(key);
            if (!isDup) {
              triples.add(key);
              insertedRows.push(row);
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
                    return { data: { id: `ev-${insertedRows.length}`, ...row }, error: null };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const repo = new FaveloDatabaseRepository(mockClient, "owner-p4");
    const walletMap = new Map<string, string>([
      [WALLET_1, "wallet-uuid-1"],
      [WALLET_2, "wallet-uuid-2"],
    ]);

    const sharedSig = "sig-phase4-multiwallet-001";
    const events: NormalizedTraderActivityEvent[] = [
      {
        txSignature: sharedSig,
        traderId: "trader-1",
        walletAddress: WALLET_1,
        slot: 310_000_001,
        blockTimestamp: "2026-12-14T02:20:00Z",
        detectedAt: "2026-12-14T02:20:01Z",
        detectionDelayMs: 1000,
        classification: "BUY",
        confidence: 0.95,
        classificationReason: "Finalized on-chain buy",
        finality: "finalized",
        tokenMint: MINT_BONK,
        tokenSymbol: "BONK",
        solAmount: 1.5,
        tokenAmount: 25_000,
        partialSellPct: null,
        sources: ["solana-rpc", "pumpfun"],
        primarySource: "solana-rpc",
        discrepancies: [],
        providerMetadata: {},
      },
      {
        txSignature: sharedSig, // Same txSignature, DIFFERENT tracked wallet -> MUST persist
        traderId: "trader-2",
        walletAddress: WALLET_2,
        slot: 310_000_001,
        blockTimestamp: "2026-12-14T02:20:00Z",
        detectedAt: "2026-12-14T02:20:01Z",
        detectionDelayMs: 1000,
        classification: "PARTIAL_SELL",
        confidence: 0.95,
        classificationReason: "Finalized on-chain partial sell",
        finality: "finalized",
        tokenMint: MINT_BONK,
        tokenSymbol: "BONK",
        solAmount: 1.5,
        tokenAmount: 25_000,
        partialSellPct: 50,
        sources: ["solana-rpc"],
        primarySource: "solana-rpc",
        discrepancies: [],
        providerMetadata: {},
      },
      {
        txSignature: sharedSig, // Same txSignature, SAME wallet 1 -> MUST be skipped as duplicate
        traderId: "trader-1",
        walletAddress: WALLET_1,
        slot: 310_000_001,
        blockTimestamp: "2026-12-14T02:20:00Z",
        detectedAt: "2026-12-14T02:20:02Z",
        detectionDelayMs: 2000,
        classification: "BUY",
        confidence: 0.95,
        classificationReason: "Duplicate observation",
        finality: "finalized",
        tokenMint: MINT_BONK,
        tokenSymbol: "BONK",
        solAmount: 1.5,
        tokenAmount: 25_000,
        partialSellPct: null,
        sources: ["solana-rpc"],
        primarySource: "solana-rpc",
        discrepancies: [],
        providerMetadata: {},
      },
      {
        txSignature: "sig-unknown-transfer", // UNKNOWN -> skipped cleanly
        traderId: "trader-1",
        walletAddress: WALLET_1,
        slot: 310_000_002,
        blockTimestamp: "2026-12-14T02:20:05Z",
        detectedAt: "2026-12-14T02:20:06Z",
        detectionDelayMs: 1000,
        classification: "UNKNOWN",
        confidence: 0.1,
        classificationReason: "Pure SOL transfer",
        finality: "finalized",
        tokenMint: null,
        tokenSymbol: null,
        solAmount: 0.5,
        tokenAmount: null,
        partialSellPct: null,
        sources: ["solana-rpc"],
        primarySource: "solana-rpc",
        discrepancies: [],
        providerMetadata: {},
      },
    ];

    const summary = await persistVerifiedActivityEvents(repo, events, walletMap);
    expect(summary.persisted).toBe(2);
    expect(summary.duplicatesSkipped).toBe(1);
    expect(summary.skippedUnclassified).toBe(1);
    expect(summary.errors).toEqual([]);
    expect(insertedRows[0]?.["tx_signature"]).toBe(sharedSig);
    expect(insertedRows[1]?.["tx_signature"]).toBe(sharedSig);
    expect(insertedRows[0]?.["trader_wallet_id"]).toBe("wallet-uuid-1");
    expect(insertedRows[1]?.["trader_wallet_id"]).toBe("wallet-uuid-2");
  });
});
