import { FomoReadOnlyAdapter } from "../src/modules/adapters/fomo";
import {
  PumpFunDeveloperApiAdapter,
  type PumpFunLeaderboardPeriod,
} from "../src/modules/adapters/pumpfun";

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  ASSETS: AssetsBinding;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  /** Strictly server-side Pump.fun Developer API key. Never returned to browsers. */
  PUMPFUN_API_KEY?: string;
  /** Strictly server-side FOMO API credentials (disabled by default). Never returned to browsers. */
  FOMO_API_ENABLED?: string;
  FOMO_API_BASE_URL?: string;
  FOMO_API_KEY?: string;
  /** Optional Solana RPC endpoint (defaults to public mainnet-beta dev/testing RPC). */
  SOLANA_RPC_URL?: string;
}

const DEFAULT_PUBLIC_SOLANA_RPC = "https://api.mainnet-beta.solana.com";
/**
 * Free, no-key public Solana RPC fallbacks used ONLY when the primary endpoint rejects the
 * Cloudflare Worker network (e.g. HTTP 403 "Your IP or provider is blocked from this endpoint").
 * All entries are public development/testing infrastructure — never paid providers.
 */
const PUBLIC_SOLANA_RPC_FALLBACKS = ["https://solana-rpc.publicnode.com"] as const;

export interface SolanaRpcCandidate {
  url: string;
  isCustom: boolean;
}

/** Ordered read-only RPC candidates: configured endpoint first, then public mainnet-beta, then free fallbacks. */
export function listSolanaRpcCandidates(env: { SOLANA_RPC_URL?: string }): SolanaRpcCandidate[] {
  const configured = normalizeSecretValue(env.SOLANA_RPC_URL);
  const urls = configured
    ? [configured, DEFAULT_PUBLIC_SOLANA_RPC, ...PUBLIC_SOLANA_RPC_FALLBACKS]
    : [DEFAULT_PUBLIC_SOLANA_RPC, ...PUBLIC_SOLANA_RPC_FALLBACKS];

  const seen = new Set<string>();
  const candidates: SolanaRpcCandidate[] = [];
  for (const url of urls) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    candidates.push({ url, isCustom: Boolean(configured) && url === configured });
  }
  return candidates;
}

export function isPublicSolanaRpcEndpoint(url: string): boolean {
  return url === DEFAULT_PUBLIC_SOLANA_RPC || (PUBLIC_SOLANA_RPC_FALLBACKS as readonly string[]).includes(url);
}

interface SolanaRpcAttempt {
  url: string;
  status: number;
  ok: boolean;
  bodyText: string;
  retryAfter: string | null;
}

/**
 * Attempts the JSON-RPC request against each candidate in order. A candidate is only
 * abandoned on infrastructure failures (403 IP blocks, 429, 5xx, network errors) — never
 * on a valid JSON-RPC application-level error such as an unknown signature.
 */
async function postSolanaRpcWithFallback(
  env: Env,
  rpcBody: Record<string, unknown>,
): Promise<{ attempt: SolanaRpcAttempt; usedFallback: boolean } | { error: string }> {
  const candidates = listSolanaRpcCandidates(env);
  let lastError = "Failed to reach Solana RPC endpoint.";

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]!;
    try {
      const upstream = await fetch(candidate.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(rpcBody),
      });
      const bodyText = await upstream.text();
      const attempt: SolanaRpcAttempt = {
        url: candidate.url,
        status: upstream.status,
        ok: upstream.ok,
        bodyText,
        retryAfter: upstream.headers.get("Retry-After"),
      };

      const blockedByProvider =
        upstream.status === 403 || bodyText.includes("blocked from this endpoint");
      const retryable = blockedByProvider || upstream.status === 429 || upstream.status >= 500;
      if (retryable && i < candidates.length - 1) {
        lastError = blockedByProvider
          ? `Solana RPC endpoint blocked this Worker (HTTP ${upstream.status}).`
          : `Solana RPC HTTP ${upstream.status}.`;
        continue;
      }
      return { attempt, usedFallback: i > 0 };
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Failed to reach Solana RPC endpoint.";
    }
  }

  return { error: lastError };
}

/** Strict read-only allowlist for Solana JSON-RPC proxy (zero signing/execution). */
export const ALLOWED_READONLY_SOLANA_RPC_METHODS = new Set<string>([
  "getHealth",
  "getSlot",
  "getSignaturesForAddress",
  "getTransaction",
  "getBalance",
  "getTokenAccountsByOwner",
]);

/**
 * Blocks accidental exposure of a Supabase service_role or secret key.
 * Only the public anon / publishable key may ever be sent to the browser.
 */
export function isUnsafeSupabaseKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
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
    const payload = JSON.parse(atob(padded)) as { role?: string };
    return payload.role === "service_role";
  } catch {
    return false;
  }
}

export function isValidSupabaseUrl(raw: string): boolean {
  try {
    const parsed = new URL(normalizeSecretValue(raw));
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Removes accidental paste artifacts (surrounding quotes, newlines, zero-width
 * characters, or pasted `KEY=...` prefixes) from secret values.
 */
export function normalizeSecretValue(raw: string | undefined | null): string {
  if (!raw) return "";
  let value = raw
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .trim();

  value = value.replace(/^(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*/, "");
  if (value.startsWith("=")) {
    value = value.slice(1).trim();
  }

  for (let i = 0; i < 2; i += 1) {
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith("`") && value.endsWith("`"))
    ) {
      value = value.slice(1, -1).trim();
    }
  }

  return value.replace(/\s+/g, "");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function buildPublicConfigPayload(
  env: Pick<Env, "VITE_SUPABASE_URL" | "VITE_SUPABASE_ANON_KEY">,
) {
  const url = normalizeSecretValue(env.VITE_SUPABASE_URL) || null;
  const anonKey = normalizeSecretValue(env.VITE_SUPABASE_ANON_KEY) || null;

  if (!url || !anonKey) {
    return {
      configured: false,
      securityBlocked: false,
      url: null,
      anonKey: null,
      reason: "Supabase public credentials are not configured in Worker secrets.",
    };
  }

  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();

  if (!host || !url.toLowerCase().startsWith("https://")) {
    return {
      configured: false,
      securityBlocked: false,
      url: null,
      anonKey: null,
      reason: url.toLowerCase().startsWith("https://")
        ? "VITE_SUPABASE_URL is not a valid URL (hostname missing)."
        : "VITE_SUPABASE_URL must start with https:// (Project URL, not the dashboard link).",
    };
  }

  if (isUnsafeSupabaseKey(anonKey)) {
    return {
      configured: false,
      securityBlocked: true,
      url: null,
      anonKey: null,
      reason:
        "SECURITY BLOCK: A Supabase service_role or secret key was detected in VITE_SUPABASE_ANON_KEY. Only the public anon key is allowed.",
    };
  }

  return {
    configured: true,
    securityBlocked: false,
    url,
    anonKey,
  };
}

function createWorkerPumpFunAdapter(env: Pick<Env, "PUMPFUN_API_KEY">): PumpFunDeveloperApiAdapter {
  const apiKey = normalizeSecretValue(env.PUMPFUN_API_KEY) || null;
  return new PumpFunDeveloperApiAdapter({
    serverApiKey: apiKey,
    isBrowserRuntime: false,
  });
}

function createWorkerFomoAdapter(
  env: Pick<Env, "FOMO_API_ENABLED" | "FOMO_API_BASE_URL" | "FOMO_API_KEY">,
): FomoReadOnlyAdapter {
  const enabled = normalizeSecretValue(env.FOMO_API_ENABLED).toLowerCase() === "true";
  const baseUrl = normalizeSecretValue(env.FOMO_API_BASE_URL) || null;
  const apiKey = normalizeSecretValue(env.FOMO_API_KEY) || null;
  return new FomoReadOnlyAdapter({
    enabled,
    baseUrl,
    serverApiKey: apiKey,
    isBrowserRuntime: false,
  });
}

async function handleSolanaRpcProxy(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed. Use POST." }, 405);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON-RPC payload." }, 400);
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: "Batch or malformed JSON-RPC requests are not permitted." }, 400);
  }

  const rpcReq = body as { jsonrpc?: string; id?: unknown; method?: unknown; params?: unknown };
  const method = typeof rpcReq.method === "string" ? rpcReq.method : "";
  if (!ALLOWED_READONLY_SOLANA_RPC_METHODS.has(method)) {
    return jsonResponse(
      {
        ok: false,
        error: `SECURITY BLOCK: Solana RPC method '${method}' is forbidden. Favelo Bot is strictly READ-ONLY (PAPER TRADING ONLY).`,
      },
      403,
    );
  }

  const result = await postSolanaRpcWithFallback(env, {
    jsonrpc: "2.0",
    id: rpcReq.id ?? 1,
    method,
    params: Array.isArray(rpcReq.params) ? rpcReq.params : [],
  });

  if ("error" in result) {
    return jsonResponse({ ok: false, error: result.error }, 502);
  }

  const { attempt, usedFallback } = result;
  return new Response(attempt.bodyText, {
    status: attempt.status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-favelo-rpc-endpoint": attempt.url,
      "x-favelo-rpc-fallback": usedFallback ? "1" : "0",
      ...(attempt.retryAfter ? { "retry-after": attempt.retryAfter } : {}),
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const urlObj = new URL(request.url);
    const { pathname, searchParams } = urlObj;

    if (pathname === "/api/supabase-config" && request.method === "GET") {
      return jsonResponse(buildPublicConfigPayload(env));
    }

    if (pathname === "/api/health" && request.method === "GET") {
      const config = buildPublicConfigPayload(env);
      const hasPumpFunKey = Boolean(normalizeSecretValue(env.PUMPFUN_API_KEY));
      const solanaRpcUrl = normalizeSecretValue(env.SOLANA_RPC_URL) || DEFAULT_PUBLIC_SOLANA_RPC;
      return jsonResponse({
        ok: true,
        app: "Favelo Bot",
        tradingMode: "PAPER_ONLY",
        liveTradingEnabled: false,
        supabaseConfigured: config.configured,
        securityBlocked: config.securityBlocked,
        providers: {
          pumpfun: hasPumpFunKey ? "CONFIGURED_SERVER_SIDE" : "NOT_CONFIGURED",
          solanaRpc: solanaRpcUrl === DEFAULT_PUBLIC_SOLANA_RPC ? "PUBLIC_DEV_ENDPOINT" : "CUSTOM_RPC",
          fomo: "DISABLED_UNVERIFIED",
        },
      });
    }

    if (pathname === "/api/providers/status" && request.method === "GET") {
      const hasPumpFunKey = Boolean(normalizeSecretValue(env.PUMPFUN_API_KEY));
      const fomoAdapter = createWorkerFomoAdapter(env);
      const fomoStatus = fomoAdapter.getStatus();
      const solanaRpcUrl = normalizeSecretValue(env.SOLANA_RPC_URL) || DEFAULT_PUBLIC_SOLANA_RPC;
      return jsonResponse({
        ok: true,
        tradingMode: "PAPER_ONLY",
        liveTradingEnabled: false,
        pumpfun: {
          configured: hasPumpFunKey,
          status: hasPumpFunKey ? "NOT_CONFIGURED" : "NOT_CONFIGURED",
          requiresHealthCheck: hasPumpFunKey,
          lastSuccessfulSyncAt: null,
          note: hasPumpFunKey
            ? "Server-side PUMPFUN_API_KEY present. Run /api/providers/health to verify live CONNECTED status."
            : "PUMPFUN_API_KEY is not set in Cloudflare Worker secrets (NOT CONFIGURED).",
        },
        solanaRpc: {
          configured: true,
          status: "NOT_CONFIGURED",
          isPublicDevEndpoint: solanaRpcUrl === DEFAULT_PUBLIC_SOLANA_RPC,
          endpointHost: (() => {
            try {
              return new URL(solanaRpcUrl).hostname;
            } catch {
              return "invalid";
            }
          })(),
          note:
            solanaRpcUrl === DEFAULT_PUBLIC_SOLANA_RPC || isPublicSolanaRpcEndpoint(solanaRpcUrl)
              ? "Using public Solana mainnet RPC (development/testing infrastructure) with automatic free public fallback when the Worker network is blocked."
              : "Using configured read-only Solana RPC endpoint.",
          candidates: listSolanaRpcCandidates(env).map((c) => c.url),
        },
        fomo: {
          configured: fomoStatus.configured,
          enabled: fomoStatus.enabled,
          status: fomoStatus.providerStatus,
          lastSuccessfulSyncAt: fomoStatus.lastSuccessfulSyncAt,
          note:
            fomoStatus.lastError ??
            "FOMO adapter remains disabled until valid authorized server-side credentials are configured.",
        },
        backgroundProcessing: {
          mode: "on_demand_and_cron_ready",
          continuous24x7Guaranteed: false,
          note: "Cloudflare Workers Free supports on-demand sync and scheduled polling via Cron Triggers, not persistent 24/7 WebSocket listeners.",
        },
      });
    }

    if (pathname === "/api/providers/health" && request.method === "GET") {
      const pumpAdapter = createWorkerPumpFunAdapter(env);
      const hasPumpKey = Boolean(normalizeSecretValue(env.PUMPFUN_API_KEY));
      if (hasPumpKey) {
        await pumpAdapter.checkHealth();
      }
      const pumpStatus = pumpAdapter.getStatus();

      const fomoAdapter = createWorkerFomoAdapter(env);
      const fomoInitial = fomoAdapter.getStatus();
      if (fomoInitial.enabled && fomoInitial.configured) {
        await fomoAdapter.checkHealth();
      }
      const fomoStatus = fomoAdapter.getStatus();

      const solanaRpcUrl = normalizeSecretValue(env.SOLANA_RPC_URL) || DEFAULT_PUBLIC_SOLANA_RPC;
      let solanaStatus: "CONNECTED" | "ERROR" = "ERROR";
      let solanaLatencyMs: number | null = null;
      let solanaLastSyncAt: string | null = null;
      let solanaError: string | null = null;
      let solanaEndpointHost = "unknown";
      let solanaUsedFallback = false;
      const rpcStart = Date.now();
      const rpcProbe = await postSolanaRpcWithFallback(env, {
        jsonrpc: "2.0",
        id: 1,
        method: "getSlot",
        params: [{ commitment: "finalized" }],
      });
      solanaLatencyMs = Math.max(1, Date.now() - rpcStart);
      if ("error" in rpcProbe) {
        solanaError = rpcProbe.error;
      } else {
        solanaUsedFallback = rpcProbe.usedFallback;
        try {
          solanaEndpointHost = new URL(rpcProbe.attempt.url).hostname;
        } catch {
          solanaEndpointHost = "invalid";
        }
        if (rpcProbe.attempt.ok) {
          try {
            const parsed = JSON.parse(rpcProbe.attempt.bodyText) as {
              result?: unknown;
              error?: { message?: string };
            };
            if (typeof parsed.result === "number") {
              solanaStatus = "CONNECTED";
              solanaLastSyncAt = new Date().toISOString();
            } else {
              solanaError = parsed.error?.message ?? "Unexpected Solana RPC response.";
            }
          } catch {
            solanaError = "Solana RPC returned non-JSON response.";
          }
        } else {
          solanaError = `Solana RPC HTTP ${rpcProbe.attempt.status}`;
        }
      }

      return jsonResponse({
        ok: true,
        checkedAt: new Date().toISOString(),
        tradingMode: "PAPER_ONLY",
        liveTradingEnabled: false,
        pumpfun: {
          status: pumpStatus.providerStatus,
          configured: hasPumpKey,
          lastSuccessfulSyncAt: pumpStatus.lastSuccessfulSyncAt,
          latencyMs: pumpStatus.lastLatencyMs,
          rateLimitRemaining: pumpStatus.rateLimit.remaining,
          lastError: pumpStatus.lastError,
        },
        fomo: {
          status: fomoStatus.providerStatus,
          enabled: fomoStatus.enabled,
          configured: fomoStatus.configured,
          lastSuccessfulSyncAt: fomoStatus.lastSuccessfulSyncAt,
          latencyMs: fomoStatus.lastLatencyMs,
          lastError: fomoStatus.lastError,
        },
        solanaRpc: {
          status: solanaStatus,
          isPublicDevEndpoint: isPublicSolanaRpcEndpoint(solanaEndpointHost === "unknown" ? solanaRpcUrl : `https://${solanaEndpointHost}`),
          usedFallbackEndpoint: solanaUsedFallback,
          endpointHost: solanaEndpointHost,
          lastSuccessfulSyncAt: solanaLastSyncAt,
          latencyMs: solanaLatencyMs,
          lastError: solanaError,
        },
      });
    }

    if (pathname === "/api/system/heartbeat" && request.method === "GET") {
      return jsonResponse({
        ok: true,
        appName: "Favelo Bot",
        version: "0.9.0",
        phase: 8,
        tradingMode: "PAPER_ONLY",
        liveTradingEnabled: false,
        autoTradingEnabled: false,
        monthlyBudgetEur: 0,
        runtime: "cloudflare-workers-free",
        alwaysOn24x7: false,
        hostingNote:
          "Cloudflare Workers Free tier is request-driven (ephemeral isolates, no 24x7 background daemon). Sync cycles run when the dashboard is open or triggered; checkpoints resume safely after idle gaps.",
        checkedAt: new Date().toISOString(),
      });
    }

    if (pathname === "/api/fomo/signals" && request.method === "GET") {
      const fomoAdapter = createWorkerFomoAdapter(env);
      const limit = Number(searchParams.get("limit") ?? 25);
      const result = await fomoAdapter.fetchRecentSignalsResult(limit);
      return jsonResponse({ ...result, status: fomoAdapter.getStatus() });
    }

    if (pathname === "/api/solana/rpc") {
      return handleSolanaRpcProxy(request, env);
    }

    // Server-side read-only Pump.fun proxy routes (PUMPFUN_API_KEY never leaves the Worker)
    if (pathname === "/api/pumpfun/leaderboard" && request.method === "GET") {
      const adapter = createWorkerPumpFunAdapter(env);
      const limit = Number(searchParams.get("limit") ?? 25);
      const periodRaw = searchParams.get("period") ?? "daily";
      const period: PumpFunLeaderboardPeriod =
        periodRaw === "weekly" || periodRaw === "monthly" || periodRaw === "all"
          ? periodRaw
          : "daily";
      const result = await adapter.getLeaderboard(limit, period);
      return jsonResponse({ ...result, status: adapter.getStatus() }, result.ok ? 200 : 200);
    }

    if (pathname === "/api/pumpfun/profile" && request.method === "GET") {
      const address = searchParams.get("address")?.trim() ?? "";
      if (!address) {
        return jsonResponse({ ok: false, error: { code: "INVALID_SCHEMA", message: "Missing address parameter." } }, 400);
      }
      const adapter = createWorkerPumpFunAdapter(env);
      const result = await adapter.getProfile(address);
      return jsonResponse({ ...result, status: adapter.getStatus() });
    }

    if (pathname === "/api/pumpfun/positions" && request.method === "GET") {
      const address = searchParams.get("address")?.trim() ?? "";
      if (!address) {
        return jsonResponse({ ok: false, error: { code: "INVALID_SCHEMA", message: "Missing address parameter." } }, 400);
      }
      const adapter = createWorkerPumpFunAdapter(env);
      const result = await adapter.getWalletPositions(address);
      return jsonResponse({ ...result, status: adapter.getStatus() });
    }

    if (pathname === "/api/pumpfun/trades" && request.method === "GET") {
      const address = searchParams.get("address")?.trim() ?? "";
      if (!address) {
        return jsonResponse({ ok: false, error: { code: "INVALID_SCHEMA", message: "Missing address parameter." } }, 400);
      }
      const limit = Number(searchParams.get("limit") ?? 50);
      const cursor = searchParams.get("cursor");
      const since = searchParams.get("since");
      const adapter = createWorkerPumpFunAdapter(env);
      const result = await adapter.getWalletTradeHistoryPage(address, { limit, cursor, since });
      return jsonResponse({ ...result, status: adapter.getStatus() });
    }

    return env.ASSETS.fetch(request);
  },
};
