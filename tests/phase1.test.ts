import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vite-plus/test";
import {
  FaveloDatabaseRepository,
  checkDatabaseHealth,
  createSafeSupabaseClient,
  isServiceRoleJwt,
} from "../src/modules/database";
import { DEFAULT_RISK_SETTINGS } from "../src/modules/risk-management";

/**
 * Lightweight in-memory Supabase query builder mock for deterministic Phase 1 tests.
 */
interface MockResponse {
  data: unknown;
  error: { code?: string; message: string } | null;
}

function createMockSupabaseClient(
  handler: (table: string, op: string, payload?: unknown) => MockResponse | Promise<MockResponse>,
): SupabaseClient {
  const from = (table: string) => {
    let op = "select";
    let payload: unknown = undefined;

    const execute = async (): Promise<MockResponse> => handler(table, op, payload);

    const builder = {
      select() {
        return builder;
      },
      insert(row: unknown) {
        op = "insert";
        payload = row;
        return builder;
      },
      update(row: unknown) {
        op = "update";
        payload = row;
        return builder;
      },
      upsert(row: unknown) {
        op = "upsert";
        payload = row;
        return builder;
      },
      eq() {
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
        return builder;
      },
      single() {
        return execute();
      },
      maybeSingle() {
        return execute();
      },
      then<TResult1 = MockResponse, TResult2 = never>(
        onfulfilled?: ((value: MockResponse) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return execute().then(onfulfilled, onrejected);
      },
    };
    return builder;
  };

  return { from } as unknown as SupabaseClient;
}

function makeFakeJwt(role: string): string {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = btoa(JSON.stringify({ role, iss: "supabase" }));
  return `${header}.${payload}.signature`;
}

describe("Favelo Bot — Phase 1 Supabase Integration & Persistence Tests", () => {
  test("Supabase connection handling: missing credentials & service_role key rejection", async () => {
    const unconfigured = createSafeSupabaseClient(null, null);
    expect(unconfigured.status).toBe("unconfigured");
    expect(unconfigured.client).toBeNull();

    const healthUnconfigured = await checkDatabaseHealth(unconfigured, null);
    expect(healthUnconfigured.status).toBe("unconfigured");

    const serviceRoleKey = makeFakeJwt("service_role");
    expect(isServiceRoleJwt(serviceRoleKey)).toBe(true);
    expect(isServiceRoleJwt("sb_secret_fake_key_123")).toBe(true);

    const blocked = createSafeSupabaseClient("https://example.supabase.co", serviceRoleKey);
    expect(blocked.status).toBe("security_blocked");
    expect(blocked.client).toBeNull();

    const healthBlocked = await checkDatabaseHealth(blocked, "user-1");
    expect(healthBlocked.status).toBe("security_blocked");

    const anonKey = makeFakeJwt("anon");
    expect(isServiceRoleJwt(anonKey)).toBe(false);
    const okClient = createSafeSupabaseClient("https://example.supabase.co", anonKey);
    expect(okClient.status).toBe("ready");
    expect(okClient.client).not.toBeNull();

    const healthUnauth = await checkDatabaseHealth(okClient, null);
    expect(healthUnauth.status).toBe("unauthenticated");
  });

  test("Database health check reports connected and outage states cleanly", async () => {
    const healthyClient = createMockSupabaseClient(() => ({ data: [], error: null }));
    const okHealth = await checkDatabaseHealth(
      { client: healthyClient, status: "ready" },
      "user-123",
    );
    expect(okHealth.status).toBe("connected");
    expect(okHealth.latencyMs).not.toBeNull();

    const downClient = createMockSupabaseClient(() => {
      throw new Error("fetch failed: connection refused");
    });
    const outageHealth = await checkDatabaseHealth(
      { client: downClient, status: "ready" },
      "user-123",
    );
    expect(outageHealth.status).toBe("outage");
    expect(outageHealth.message).toContain("unreachable");
  });

  test("Database read/write operations & risk setting persistence with validation", async () => {
    let savedPayload: Record<string, unknown> | null = null;
    const client = createMockSupabaseClient((table, op, payload) => {
      if (table === "risk_settings" && op === "upsert") {
        savedPayload = payload as Record<string, unknown>;
        return { data: { id: "rs-1", ...savedPayload, updated_at: "2026-12-13T00:00:00Z" }, error: null };
      }
      return { data: [], error: null };
    });

    const repo = new FaveloDatabaseRepository(client, "user-1");

    const invalid = await repo.saveRiskSettings({
      ...DEFAULT_RISK_SETTINGS,
      stopLossPct: 10, // must be negative
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe("VALIDATION");

    const saved = await repo.saveRiskSettings({
      ...DEFAULT_RISK_SETTINGS,
      riskMode: "Conservative",
      maxOpenPositions: 5,
    });
    expect(saved.ok).toBe(true);
    expect(savedPayload).not.toBeNull();
    expect(savedPayload?.["owner_id"]).toBe("user-1");
    expect(savedPayload?.["max_open_positions"]).toBe(5);

    const snapshot = await repo.loadDashboardSnapshot();
    expect(snapshot.ok).toBe(true);
  });

  test("Paper position persistence (open & close) enforces PAPER mode and STOP guard", async () => {
    const calls: Array<{ table: string; op: string; payload: unknown }> = [];
    const client = createMockSupabaseClient((table, op, payload) => {
      calls.push({ table, op, payload });
      return {
        data: {
          id: "pos-db-1",
          owner_id: "user-1",
          execution_mode: "PAPER",
          status: op === "update" ? "closed" : "open",
        },
        error: null,
      };
    });

    const repo = new FaveloDatabaseRepository(client, "user-1");

    // Blocked when STOP is active
    const stoppedOpen = await repo.openPaperPosition({
      tokenMint: "Mint111111111111111111111111111111111111111",
      tokenSymbol: "$PEPEFROG",
      tokenName: "Pepe Frog",
      entryPriceSol: 0.005,
      sizeSol: 2,
      emergencyStopped: true,
    });
    expect(stoppedOpen.ok).toBe(false);
    if (!stoppedOpen.ok) expect(stoppedOpen.error.code).toBe("STOP_ACTIVE");

    // Allowed when STOP is inactive
    const opened = await repo.openPaperPosition({
      tokenMint: "Mint111111111111111111111111111111111111111",
      tokenSymbol: "$PEPEFROG",
      tokenName: "Pepe Frog",
      entryPriceSol: 0.005,
      sizeSol: 2,
      emergencyStopped: false,
    });
    expect(opened.ok).toBe(true);

    // Close persisted paper position
    const closed = await repo.closePaperPosition({
      positionId: "pos-db-1",
      realizedPnlSol: 0.85,
    });
    expect(closed.ok).toBe(true);
    expect(calls.some((c) => c.table === "bot_positions" && c.op === "update")).toBe(true);
  });

  test("Duplicate event protection handles PostgreSQL 23505 idempotently", async () => {
    const client = createMockSupabaseClient(() => ({
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    }));
    const repo = new FaveloDatabaseRepository(client, "user-1");

    const dupEvent = await repo.recordTraderEvent({
      traderWalletId: "tw-1",
      sourceAdapter: "pumpfun",
      idempotencyKey: "pumpfun:tx1:wallet1:mint1:BUY",
      txSignature: "tx1",
      slot: 312_000_000,
      tokenMint: "mint1",
      side: "BUY",
      amountSol: 1.5,
    });
    expect(dupEvent.ok).toBe(true);
    if (dupEvent.ok) expect(dupEvent.duplicate).toBe(true);

    const dupOrder = await repo.recordPaperOrder({
      idempotencyKey: "order:tx1",
      mode: "PAPER",
      side: "BUY",
      tokenMint: "mint1",
      tokenSymbol: "$PEPEFROG",
      requestedSol: 1.5,
      emergencyStopped: false,
    });
    expect(dupOrder.ok).toBe(true);
    if (dupOrder.ok) expect(dupOrder.duplicate).toBe(true);
  });

  test("RLS access assumptions & database outage error handling", async () => {
    // 1. Unauthenticated access rejected before hitting DB
    const dummyClient = createMockSupabaseClient(() => ({ data: [], error: null }));
    const unauthRepo = new FaveloDatabaseRepository(dummyClient, null);
    const unauthRes = await unauthRepo.loadDashboardSnapshot();
    expect(unauthRes.ok).toBe(false);
    if (!unauthRes.ok) expect(unauthRes.error.code).toBe("UNAUTHENTICATED");

    // 2. PostgreSQL 42501 RLS violation classified as RLS_DENIED
    const rlsClient = createMockSupabaseClient(() => ({
      data: null,
      error: { code: "42501", message: "new row violates row-level security policy" },
    }));
    const rlsRepo = new FaveloDatabaseRepository(rlsClient, "user-1");
    const rlsRes = await rlsRepo.appendExecutionLog({
      level: "INFO",
      moduleName: "test",
      message: "test",
    });
    expect(rlsRes.ok).toBe(false);
    if (!rlsRes.ok) expect(rlsRes.error.code).toBe("RLS_DENIED");

    // 3. Database outage handled gracefully without crashing
    const outageClient = createMockSupabaseClient(() => ({
      data: null,
      error: { code: "57P01", message: "terminating connection due to administrator command" },
    }));
    const outageRepo = new FaveloDatabaseRepository(outageClient, "user-1");
    const outageRes = await outageRepo.loadDashboardSnapshot();
    expect(outageRes.ok).toBe(false);
    if (!outageRes.ok) expect(outageRes.error.code).toBe("OUTAGE");
  });

  test("STOP persistence and unconditional LIVE trading rejection", async () => {
    let savedSystem: Record<string, unknown> | null = null;
    const client = createMockSupabaseClient((table, op, payload) => {
      if (table === "system_settings" && op === "upsert") {
        savedSystem = payload as Record<string, unknown>;
        return { data: { id: "sys-1", ...savedSystem }, error: null };
      }
      return { data: { id: "ord-1" }, error: null };
    });

    const repo = new FaveloDatabaseRepository(client, "user-1");

    // Persist STOP = true and verify live_trading_enabled is always false
    const stopRes = await repo.saveSystemSettings({ emergencyStopActive: true, lastProcessedSlot: 42 });
    expect(stopRes.ok).toBe(true);
    expect(savedSystem?.["emergency_stop_active"]).toBe(true);
    expect(savedSystem?.["live_trading_enabled"]).toBe(false);
    expect(savedSystem?.["trading_mode"]).toBe("PAPER_ONLY");

    // Reject LIVE order unconditionally
    const liveOrder = await repo.recordPaperOrder({
      idempotencyKey: "live-attempt-1",
      mode: "LIVE",
      side: "BUY",
      tokenMint: "mint1",
      tokenSymbol: "$PEPEFROG",
      requestedSol: 1,
      emergencyStopped: false,
    });
    expect(liveOrder.ok).toBe(false);
    if (!liveOrder.ok) expect(liveOrder.error.code).toBe("LIVE_TRADING_BLOCKED");

    // Reject PAPER BUY when STOP is active
    const stoppedBuy = await repo.recordPaperOrder({
      idempotencyKey: "stopped-buy-1",
      mode: "PAPER",
      side: "BUY",
      tokenMint: "mint1",
      tokenSymbol: "$PEPEFROG",
      requestedSol: 1,
      emergencyStopped: true,
    });
    expect(stoppedBuy.ok).toBe(false);
    if (!stoppedBuy.ok) expect(stoppedBuy.error.code).toBe("STOP_ACTIVE");
  });
});
