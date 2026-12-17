import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getPublicSupabaseConfig, resolvePublicSupabaseConfig } from "../../config/runtime";
import type { DatabaseHealthReport } from "./types";

/**
 * Inspects a JWT string (without verifying signature) to detect accidental
 * exposure of a Supabase `service_role` key in frontend environment variables.
 */
export function isServiceRoleJwt(key: string): boolean {
  const trimmed = key.trim();
  if (trimmed.startsWith("sb_secret_")) {
    return true;
  }
  const parts = trimmed.split(".");
  if (parts.length !== 3) {
    return false;
  }
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const json = atob(padded);
    const payload = JSON.parse(json) as { role?: string };
    return payload.role === "service_role";
  } catch {
    return false;
  }
}

export interface SupabaseClientInitResult {
  client: SupabaseClient | null;
  status: "ready" | "unconfigured" | "security_blocked";
  reason?: string;
}

export function createSafeSupabaseClient(
  url: string | null,
  anonKey: string | null,
): SupabaseClientInitResult {
  if (!url || !anonKey) {
    return {
      client: null,
      status: "unconfigured",
      reason:
        "Supabase credentials are not set. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.local.",
    };
  }

  if (isServiceRoleJwt(anonKey)) {
    return {
      client: null,
      status: "security_blocked",
      reason:
        "SECURITY BLOCK: A Supabase service_role or secret key was detected in VITE_SUPABASE_ANON_KEY. Only the public anon key is allowed in the browser.",
    };
  }

  const client = createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });

  return { client, status: "ready" };
}

let cachedInit: SupabaseClientInitResult | null = null;

export function getSupabaseClientInit(): SupabaseClientInitResult {
  if (!cachedInit) {
    const { url, anonKey } = getPublicSupabaseConfig();
    cachedInit = createSafeSupabaseClient(url, anonKey);
  }
  return cachedInit;
}

export async function resolveSupabaseClientInit(
  fetchImpl: typeof fetch = fetch,
): Promise<SupabaseClientInitResult> {
  const current = getSupabaseClientInit();
  if (current.status === "ready" || current.status === "security_blocked") {
    return current;
  }

  const resolved = await resolvePublicSupabaseConfig(fetchImpl);
  if (resolved.securityBlocked) {
    cachedInit = {
      client: null,
      status: "security_blocked",
      reason:
        resolved.reason ??
        "SECURITY BLOCK: A Supabase service_role or secret key was detected in VITE_SUPABASE_ANON_KEY.",
    };
    return cachedInit;
  }

  if (resolved.configured && resolved.url && resolved.anonKey) {
    cachedInit = createSafeSupabaseClient(resolved.url, resolved.anonKey);
    return cachedInit;
  }

  return current;
}

function decodeJwtRole(token: string): string | null {
  const parts = token.trim().split(".");
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const payload = JSON.parse(atob(padded)) as { role?: string };
    return typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

function isMissingTableError(error: { code?: string; message?: string }): boolean {
  const code = error.code ?? "";
  const msg = (error.message ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find the table")
  );
}

function isTablePermissionDeniedError(error: {
  code?: string;
  message?: string;
  hint?: string | null;
}): boolean {
  const code = error.code ?? "";
  const msg = (error.message ?? "").toLowerCase();
  return code === "42501" && msg.includes("permission denied for table");
}

function isAnonRoleHint(error: { hint?: string | null; message?: string }): boolean {
  const hint = (error.hint ?? "").toLowerCase();
  return hint.includes("to anon");
}

export async function checkDatabaseHealth(
  init: SupabaseClientInitResult,
  userId: string | null,
): Promise<DatabaseHealthReport> {
  const checkedAt = new Date().toISOString();

  if (init.status === "security_blocked") {
    return {
      status: "security_blocked",
      message: init.reason ?? "Blocked unsafe Supabase key.",
      latencyMs: null,
      checkedAt,
    };
  }

  if (init.status === "unconfigured" || !init.client) {
    return {
      status: "unconfigured",
      message: "Supabase not configured (.env.local or Worker secrets missing). Running in local Demo Paper Mode.",
      latencyMs: null,
      checkedAt,
    };
  }

  // Verify an active authenticated JWT session before running any table query.
  // Unauthenticated / expired sessions must report Sign-in Required, never Outage.
  let effectiveUserId = userId;
  if (init.client.auth && typeof init.client.auth.getSession === "function") {
    const authStart = performance.now();
    try {
      const { data, error } = await init.client.auth.getSession();
      const authLatencyMs = Math.max(1, Math.round(performance.now() - authStart));
      if (error) {
        return {
          status: "unauthenticated",
          message: `Sign-in Required: Session could not be verified (${error.message}). Please sign in under System.`,
          latencyMs: authLatencyMs,
          checkedAt,
        };
      }
      const session = data?.session ?? null;
      const accessToken = session?.access_token ?? null;
      const jwtRole = accessToken ? decodeJwtRole(accessToken) : null;
      const isExpired =
        typeof session?.expires_at === "number" &&
        session.expires_at * 1000 <= Date.now();

      if (!session || !accessToken || !session.user?.id || isExpired || (jwtRole && jwtRole !== "authenticated")) {
        return {
          status: "unauthenticated",
          message:
            "Sign-in Required: Supabase is connected. Sign in under System to enable RLS-scoped paper trading persistence.",
          latencyMs: authLatencyMs,
          checkedAt,
        };
      }
      effectiveUserId = session.user.id;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Network error reaching Supabase.";
      return {
        status: "outage",
        message: `Supabase temporarily unreachable: ${message}`,
        latencyMs: null,
        checkedAt,
      };
    }
  } else if (!effectiveUserId) {
    return {
      status: "unauthenticated",
      message:
        "Sign-in Required: Supabase is connected. Sign in under System to enable RLS-scoped paper trading persistence.",
      latencyMs: null,
      checkedAt,
    };
  }

  const start = performance.now();
  try {
    const [coreCheck, phase2Check] = await Promise.all([
      init.client
        .from("system_settings")
        .select("id")
        .eq("owner_id", effectiveUserId)
        .limit(1),
      init.client
        .from("trader_scores")
        .select("id")
        .eq("owner_id", effectiveUserId)
        .limit(1),
    ]);

    const latencyMs = Math.max(1, Math.round(performance.now() - start));

    if (coreCheck.error) {
      if (isMissingTableError(coreCheck.error)) {
        return {
          status: "outage",
          message:
            "SQL migrations 0001–0003 are not applied yet (missing system_settings). Run supabase/migrations/0001..0005 in Supabase SQL Editor.",
          latencyMs,
          checkedAt,
        };
      }
      if (isTablePermissionDeniedError(coreCheck.error)) {
        if (isAnonRoleHint(coreCheck.error)) {
          return {
            status: "unauthenticated",
            message:
              "Sign-in Required: Request executed as anonymous role. Please sign in under System to enable RLS-scoped persistence.",
            latencyMs,
            checkedAt,
          };
        }
        return {
          status: "outage",
          message:
            "Missing PostgreSQL table GRANTs for role `authenticated` (42501 on system_settings). Run supabase/migrations/0005_fix_authenticated_table_grants.sql in Supabase SQL Editor.",
          latencyMs,
          checkedAt,
        };
      }
      return {
        status: "outage",
        message: `Database check failed (${coreCheck.error.code ?? "ERR"}): ${coreCheck.error.message}`,
        latencyMs,
        checkedAt,
      };
    }

    if (phase2Check.error) {
      if (isMissingTableError(phase2Check.error)) {
        return {
          status: "outage",
          message:
            "SQL migration 0004_phase2_trader_intelligence.sql is not applied yet (missing trader_scores). Run it in Supabase SQL Editor.",
          latencyMs,
          checkedAt,
        };
      }
      if (isTablePermissionDeniedError(phase2Check.error)) {
        return {
          status: "outage",
          message:
            "Missing PostgreSQL table GRANTs for role `authenticated` (42501 on trader_scores). Run supabase/migrations/0005_fix_authenticated_table_grants.sql in Supabase SQL Editor.",
          latencyMs,
          checkedAt,
        };
      }
      return {
        status: "outage",
        message: `Phase 2 schema check failed (${phase2Check.error.code ?? "ERR"}): ${phase2Check.error.message}`,
        latencyMs,
        checkedAt,
      };
    }

    return {
      status: "connected",
      message: "Supabase PostgreSQL connected (5/5 migrations · RLS active · Paper Only).",
      latencyMs,
      checkedAt,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network error reaching Supabase.";
    return {
      status: "outage",
      message: `Database temporarily unreachable: ${message}`,
      latencyMs: null,
      checkedAt,
    };
  }
}
