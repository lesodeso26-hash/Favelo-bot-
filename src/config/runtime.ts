/**
 * Runtime Configuration & Safety Locks (Phase 1).
 *
 * Non-negotiable guardrails:
 * - PAPER TRADING ONLY
 * - Live trading is hard-disabled at compile and runtime
 * - No private keys, seed phrases, or Supabase service_role keys may ever exist in frontend config
 */

export const RUNTIME_CONFIG = Object.freeze({
  appName: "Favelo Bot",
  version: "0.9.0",
  phase: 8 as const,
  tradingMode: "PAPER_ONLY" as const,
  liveTradingEnabled: false as const,
  autoTradingEnabled: false as const,
  monthlyBudgetEur: 0 as const,
  defaultSolEurRate: 174.86,
});

export function assertPaperTradingOnly(): void {
  if (
    RUNTIME_CONFIG.liveTradingEnabled !== false ||
    RUNTIME_CONFIG.autoTradingEnabled !== false ||
    RUNTIME_CONFIG.tradingMode !== "PAPER_ONLY"
  ) {
    throw new Error("SECURITY VIOLATION: Live trading is permanently disabled (PAPER TRADING ONLY).");
  }
}

export interface PublicSupabaseConfig {
  url: string | null;
  anonKey: string | null;
  configured: boolean;
  securityBlocked?: boolean;
  reason?: string;
}

export function getPublicSupabaseConfig(): PublicSupabaseConfig {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim() || null;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() || null;
  return {
    url,
    anonKey,
    configured: Boolean(url && anonKey),
  };
}

function sanitizeIncomingSecret(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .replace(/^(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*/, "")
    .replace(/^["'`]|["'`]$/g, "")
    .replace(/\s+/g, "");
  return value || null;
}

/**
 * Resolves public Supabase credentials from build-time Vite env vars first,
 * falling back to the Worker's `/api/supabase-config` endpoint when deployed
 * with Project Secrets. Never returns or accepts private/service_role keys.
 */
export async function resolvePublicSupabaseConfig(
  fetchImpl: typeof fetch = fetch,
): Promise<PublicSupabaseConfig> {
  const local = getPublicSupabaseConfig();
  if (local.configured) {
    return local;
  }

  try {
    const response = await fetchImpl("/api/supabase-config", {
      method: "GET",
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) {
      return local;
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      return local;
    }
    const data = (await response.json()) as Partial<PublicSupabaseConfig>;
    if (data.securityBlocked) {
      return {
        url: null,
        anonKey: null,
        configured: false,
        securityBlocked: true,
        reason:
          data.reason ??
          "SECURITY BLOCK: Unsafe Supabase key detected in Worker configuration.",
      };
    }
    const url = sanitizeIncomingSecret(data.url);
    const anonKey = sanitizeIncomingSecret(data.anonKey);
    const validUrl = url !== null && /^https:\/\/[^\s/]+/i.test(url);
    return {
      url: validUrl ? url : null,
      anonKey,
      configured: Boolean(validUrl && anonKey),
      reason:
        typeof data.reason === "string"
          ? data.reason
          : validUrl
            ? undefined
            : "Supabase Project URL missing or invalid (expected https://<ref>.supabase.co).",
    };
  } catch {
    return local;
  }
}
