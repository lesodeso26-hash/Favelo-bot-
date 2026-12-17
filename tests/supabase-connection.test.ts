import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vite-plus/test";
import { resolvePublicSupabaseConfig } from "../src/config/runtime";
import {
  FaveloDatabaseRepository,
  checkDatabaseHealth,
  createSafeSupabaseClient,
} from "../src/modules/database";
import { buildPublicConfigPayload, isUnsafeSupabaseKey } from "../worker/index";

function makeFakeJwt(role: string): string {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = btoa(JSON.stringify({ role, iss: "supabase" }));
  return `${header}.${payload}.signature`;
}

describe("Worker Supabase Config & Security Guards", () => {
  it("exposes valid public URL and anon key from Worker env", () => {
    const anonJwt = makeFakeJwt("anon");
    const result = buildPublicConfigPayload({
      VITE_SUPABASE_URL: "https://example.supabase.co",
      VITE_SUPABASE_ANON_KEY: anonJwt,
    });
    expect(result.configured).toBe(true);
    expect(result.securityBlocked).toBe(false);
    expect(result.url).toBe("https://example.supabase.co");
    expect(result.anonKey).toBe(anonJwt);
  });

  it("strips accidentally pasted assignment prefixes and paste artifacts", () => {
    const result = buildPublicConfigPayload({
      VITE_SUPABASE_URL: ' VITE_SUPABASE_URL="https://example.supabase.co"\n',
      VITE_SUPABASE_ANON_KEY: "export VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_abc123\n",
    });
    expect(result.configured).toBe(true);
    expect(result.url).toBe("https://example.supabase.co");
    expect(result.anonKey).toBe("sb_publishable_abc123");
  });

  it("blocks service_role JWT and sb_secret_ keys in Worker env", () => {    const serviceRoleJwt = makeFakeJwt("service_role");
    expect(isUnsafeSupabaseKey(serviceRoleJwt)).toBe(true);
    expect(isUnsafeSupabaseKey("sb_secret_1234567890")).toBe(true);

    const blocked = buildPublicConfigPayload({
      VITE_SUPABASE_URL: "https://example.supabase.co",
      VITE_SUPABASE_ANON_KEY: serviceRoleJwt,
    });
    expect(blocked.configured).toBe(false);
    expect(blocked.securityBlocked).toBe(true);
    expect(blocked.anonKey).toBeNull();
  });

  it("resolves public Supabase config from /api/supabase-config fallback", async () => {
    const anonJwt = makeFakeJwt("anon");
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          configured: true,
          securityBlocked: false,
          url: "https://example.supabase.co",
          anonKey: anonJwt,
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );

    const resolved = await resolvePublicSupabaseConfig(mockFetch);
    expect(resolved.configured).toBe(true);
    expect(resolved.url).toBe("https://example.supabase.co");
    expect(resolved.anonKey).toBe(anonJwt);
  });
});

describe("Database Health & 4 SQL Migrations Verification", () => {
  it("reports connected when both core (0001-0003) and phase2 (0004) tables exist", async () => {
    const queriedTables: string[] = [];
    const mockClient = {
      from(table: string) {
        queriedTables.push(table);
        return {
          select() {
            return {
              eq() {
                return {
                  async limit() {
                    return { data: [], error: null };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const health = await checkDatabaseHealth(
      { client: mockClient, status: "ready" },
      "user-123",
    );

    expect(health.status).toBe("connected");
    expect(health.message).toContain("5/5 migrations");
    expect(queriedTables).toEqual(["system_settings", "trader_scores"]);
  });

  it("reports Sign-in Required (never outage) when session is missing or expired", async () => {
    const mockClient = {
      auth: {
        async getSession() {
          return { data: { session: null }, error: null };
        },
      },
      from() {
        throw new Error("Should not query tables without an authenticated session");
      },
    } as unknown as SupabaseClient;

    const health = await checkDatabaseHealth(
      { client: mockClient, status: "ready" },
      "stale-user-id",
    );
    expect(health.status).toBe("unauthenticated");
    expect(health.message).toContain("Sign-in Required");
  });

  it("reports Sign-in Required when 42501 error hint indicates anon role", async () => {
    const mockClient = {
      from() {
        return {
          select() {
            return {
              eq() {
                return {
                  async limit() {
                    return {
                      data: null,
                      error: {
                        code: "42501",
                        message: "permission denied for table system_settings",
                        hint: "Grant the required privileges to the current role with: GRANT SELECT ON public.system_settings TO anon;",
                      },
                    };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const health = await checkDatabaseHealth(
      { client: mockClient, status: "ready" },
      "user-123",
    );
    expect(health.status).toBe("unauthenticated");
    expect(health.message).toContain("Sign-in Required");
  });

  it("identifies missing authenticated table GRANTs and points to migration 0005", async () => {
    const mockClient = {
      from() {
        return {
          select() {
            return {
              eq() {
                return {
                  async limit() {
                    return {
                      data: null,
                      error: {
                        code: "42501",
                        message: "permission denied for table system_settings",
                        hint: "Grant the required privileges to the current role with: GRANT SELECT ON public.system_settings TO authenticated;",
                      },
                    };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const health = await checkDatabaseHealth(
      { client: mockClient, status: "ready" },
      "user-123",
    );
    expect(health.status).toBe("outage");
    expect(health.message).toContain("0005_fix_authenticated_table_grants.sql");
  });

  it("detects missing migration 0004 (trader_scores)", async () => {
    const mockClient = {
      from(table: string) {
        return {
          select() {
            return {
              eq() {
                return {
                  async limit() {
                    if (table === "trader_scores") {
                      return {
                        data: null,
                        error: {
                          code: "PGRST205",
                          message: "Could not find the table 'public.trader_scores' in the schema cache",
                        },
                      };
                    }
                    return { data: [], error: null };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const health = await checkDatabaseHealth(
      { client: mockClient, status: "ready" },
      "user-123",
    );

    expect(health.status).toBe("outage");
    expect(health.message).toContain("0004_phase2_trader_intelligence.sql");
  });

  it("blocks service_role key in createSafeSupabaseClient", () => {
    const init = createSafeSupabaseClient(
      "https://example.supabase.co",
      makeFakeJwt("service_role"),
    );
    expect(init.status).toBe("security_blocked");
    expect(init.client).toBeNull();
  });
});

describe("Paper-Trading Save & Read Roundtrip (PAPER TRADING ONLY)", () => {
  it("persists and reads back paper positions and risk settings via FaveloDatabaseRepository", async () => {
    const store = new Map<string, Record<string, unknown>[]>();

    const mockClient = {
      from(table: string) {
        return {
          upsert(payload: Record<string, unknown>) {
            const rows = store.get(table) ?? [];
            const saved = { id: `${table}-1`, ...payload };
            store.set(table, [saved, ...rows]);
            return {
              select() {
                return {
                  async single() {
                    return { data: saved, error: null };
                  },
                };
              },
            };
          },
          insert(payload: Record<string, unknown>) {
            const rows = store.get(table) ?? [];
            const saved = {
              id: `${table}-${rows.length + 1}`,
              opened_at: new Date().toISOString(),
              created_at: new Date().toISOString(),
              ...payload,
            };
            store.set(table, [saved, ...rows]);
            return {
              select() {
                return {
                  async single() {
                    return { data: saved, error: null };
                  },
                };
              },
            };
          },
          select() {
            const getRows = () => store.get(table) ?? [];
            const chain = {
              eq() {
                return chain;
              },
              order() {
                return chain;
              },
              limit() {
                return chain;
              },
              async maybeSingle() {
                return { data: getRows()[0] ?? null, error: null };
              },
              then(resolve: (value: { data: Record<string, unknown>[]; error: null }) => void) {
                resolve({ data: getRows(), error: null });
              },
            };
            return chain;
          },
        };
      },
    } as unknown as SupabaseClient;

    const repo = new FaveloDatabaseRepository(mockClient, "owner-paper-1");

    const riskRes = await repo.saveRiskSettings({
      riskPerTradePct: 2,
      maxPositionSizePct: 8,
      stopLossPct: -12,
      takeProfitPct: 30,
      dailyLossLimitPct: -5,
    });
    expect(riskRes.ok).toBe(true);

    const posRes = await repo.openPaperPosition({
      tokenSymbol: "BONK",
      tokenName: "Bonk",
      tokenMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      entryPriceSol: 0.00000014,
      sizeSol: 1.5,
    });
    expect(posRes.ok).toBe(true);
    if (posRes.ok) {
      expect(posRes.data.execution_mode).toBe("PAPER");
      expect(posRes.data.token_symbol).toBe("BONK");
    }

    const snapshot = await repo.loadDashboardSnapshot();
    expect(snapshot.ok).toBe(true);
    if (snapshot.ok) {
      expect(snapshot.data.positions.length).toBe(1);
      expect(snapshot.data.positions[0]?.token_symbol).toBe("BONK");
      expect(snapshot.data.riskSettings?.risk_per_trade_pct).toBe(2);
    }

    const stopRes = await repo.saveSystemSettings({ emergencyStopActive: true });
    expect(stopRes.ok).toBe(true);
    if (stopRes.ok) {
      expect(stopRes.data.trading_mode).toBe("PAPER_ONLY");
      expect(stopRes.data.live_trading_enabled).toBe(false);
      expect(stopRes.data.emergency_stop_active).toBe(true);
    }
  });

  it("verifies migration 0005 security invariants (least-privilege authenticated, anon revoked, no RLS bypass)", () => {
    const rawSql = readFileSync(
      "supabase/migrations/0005_fix_authenticated_table_grants.sql",
      "utf8",
    );
    const sql = rawSql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    expect(sql).not.toMatch(/GRANT[\s\S]*?TO\s+anon\b/i);
    expect(sql).not.toMatch(/DISABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    expect(sql).not.toMatch(/SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/REVOKE\s+ALL\s+ON\s+TABLE[\s\S]*?FROM\s+anon/i);
    expect(sql).toMatch(/GRANT\s+USAGE\s+ON\s+SCHEMA\s+public\s+TO\s+authenticated/i);

    const requiredTables = [
      "tracked_traders",
      "trader_wallets",
      "trader_performance",
      "trader_events",
      "copy_signals",
      "bot_positions",
      "bot_orders",
      "risk_settings",
      "wallet_balances",
      "execution_logs",
      "system_settings",
      "trader_scores",
    ];
    for (const table of requiredTables) {
      expect(sql).toMatch(new RegExp(`GRANT\\s+[^;]+ON\\s+TABLE\\s+public\\.${table}\\s+TO\\s+authenticated`, "i"));
    }
  });
});
