/**
 * Official Pump.fun Developer API Adapter (Phase 3 — Read-Only).
 *
 * Verified against https://docs.pump.fun/ and https://docs.pump.fun/openapi.public.json
 * Base URL: https://api.pump.fun/v1
 *
 * Security & Reliability Rules:
 * - Credentials MUST stay strictly server-side (Cloudflare Worker secret `PUMPFUN_API_KEY`).
 * - Never read or expose Pump.fun API keys via `VITE_*` frontend variables or browser bundles.
 * - Handles HTTP 401, 403, 404, 429 (`Retry-After`), and 5xx responses with bounded retries
 *   and exponential backoff.
 * - Parses `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `X-Degraded`.
 * - Never claims connected/available before a real authenticated request succeeds.
 */

export interface PumpFunTokenSnapshot {
  mint: string;
  symbol: string;
  bondingCurveProgressPct: number;
  liquiditySol: number;
  observedAt: string;
}

export interface PumpFunProfile {
  walletAddress: string;
  username: string | null;
  bio: string | null;
  followersCount: number | null;
  verifiedAssociation: boolean;
  xUsername?: string | null;
  isPumpUser?: boolean;
}

export interface PumpFunLeaderboardEntry {
  walletAddress: string;
  username: string | null;
  realizedPnlSol: number | null;
  volumeSol: number | null;
  tradesCount: number | null;
}

export interface PumpFunWalletPosition {
  mint: string;
  symbol: string;
  tokenAmount: number;
  estimatedValueSol: number | null;
}

export interface PumpFunWalletTrade {
  txSignature: string;
  slot: number;
  timestamp: string;
  mint: string;
  symbol: string | null;
  side: "BUY" | "SELL";
  solAmount: number;
  tokenAmount: number;
}

export interface PumpFunTradeHistoryPage {
  trades: PumpFunWalletTrade[];
  nextCursor: string | null;
}

export type PumpFunLeaderboardPeriod = "daily" | "weekly" | "monthly" | "all";

export interface PumpFunRateLimitConfig {
  /** Default documented: 2 req/s (configurable). */
  requestsPerSecond: number;
  /** Default documented: 120-request bucket (configurable). */
  bucketSize: number;
  /** Default documented: 50,000 req/UTC day (configurable). */
  dailyBudget: number;
}

export const DEFAULT_PUMPFUN_RATE_LIMITS: Readonly<PumpFunRateLimitConfig> = Object.freeze({
  requestsPerSecond: 2,
  bucketSize: 120,
  dailyBudget: 50_000,
});

export interface PumpFunRateLimitState {
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  retryAfterMs: number | null;
  configuredDefaults: PumpFunRateLimitConfig;
}

export type ProviderHealthStatus = "CONNECTED" | "NOT_CONFIGURED" | "DISABLED" | "ERROR";

export type PumpFunErrorCode =
  | "MISSING_CREDENTIALS"
  | "FRONTEND_KEY_FORBIDDEN"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "SERVER_ERROR"
  | "INVALID_SCHEMA"
  | "NETWORK_ERROR";

export interface PumpFunResult<T> {
  ok: boolean;
  data?: T;
  cached?: boolean;
  rateLimit?: PumpFunRateLimitState;
  error?: {
    code: PumpFunErrorCode;
    httpStatus?: number;
    message: string;
    retryAfterMs?: number;
    degraded?: boolean;
  };
}

export interface PumpFunSourceStatus {
  id: "pumpfun";
  providerStatus: ProviderHealthStatus;
  availability:
    | "unconfigured"
    | "unverified"
    | "available"
    | "rate_limited"
    | "degraded"
    | "unavailable";
  lastSuccessfulSyncAt: string | null;
  lastError: string | null;
  lastLatencyMs: number | null;
  rateLimit: PumpFunRateLimitState;
  monthlyCostEur: 0;
}

export interface PumpFunAdapterConfig {
  baseUrl?: string;
  /** Server-side API key ONLY. Never pass a VITE_* browser variable here. */
  serverApiKey?: string | null;
  /** Guard flag: set true in browser contexts to prevent accidental client-side key usage. */
  isBrowserRuntime?: boolean;
  /** Per-request timeout in milliseconds (default 10_000ms). */
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** Response cache TTL in ms (0 disables caching). */
  cacheTtlMs?: number;
  rateLimitConfig?: Partial<PumpFunRateLimitConfig>;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
}

const DEFAULT_BASE_URL = "https://api.pump.fun/v1";
const MAX_BATCH_ADDRESSES = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asOptionalNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function validatePumpFunProfile(raw: unknown): PumpFunProfile | null {
  if (!isRecord(raw)) return null;
  const walletAddress = asOptionalString(
    raw["address"] ?? raw["canonical_svm_wallet"] ?? raw["walletAddress"] ?? raw["userId"],
  );
  if (!walletAddress) return null;

  return {
    walletAddress,
    username: asOptionalString(raw["username"] ?? raw["handle"]),
    bio: asOptionalString(raw["bio"]),
    followersCount: asOptionalNumber(raw["followers"] ?? raw["followersCount"]),
    verifiedAssociation: Boolean(
      raw["verifiedAssociation"] ?? raw["is_pump_user"] ?? Boolean(raw["canonical_svm_wallet"]),
    ),
    xUsername: asOptionalString(raw["x_username"]),
    isPumpUser: typeof raw["is_pump_user"] === "boolean" ? raw["is_pump_user"] : undefined,
  };
}

export function validatePumpFunProfileBatch(raw: unknown): PumpFunProfile[] | null {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["users"])
      ? raw["users"]
      : null;
  if (!list) return null;

  const parsed: PumpFunProfile[] = [];
  for (const item of list) {
    const profile = validatePumpFunProfile(item);
    if (!profile) return null;
    parsed.push(profile);
  }
  return parsed;
}

export function validatePumpFunLeaderboard(raw: unknown): PumpFunLeaderboardEntry[] | null {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["entries"])
      ? raw["entries"]
      : isRecord(raw) && Array.isArray(raw["items"])
        ? raw["items"]
        : null;
  if (!list) return null;

  const parsed: PumpFunLeaderboardEntry[] = [];
  for (const item of list) {
    if (!isRecord(item)) return null;
    const userObj = isRecord(item["user"]) ? item["user"] : null;
    const walletAddress = asOptionalString(
      item["walletAddress"] ??
        item["address"] ??
        item["userId"] ??
        userObj?.["address"] ??
        userObj?.["canonical_svm_wallet"],
    );
    if (!walletAddress) return null;
    parsed.push({
      walletAddress,
      username: asOptionalString(
        item["username"] ?? item["handle"] ?? userObj?.["username"],
      ),
      realizedPnlSol: asOptionalNumber(
        item["realizedPnlSol"] ?? item["realized_pnl_sol"] ?? item["pnlSol"] ?? item["pnl_sol"],
      ),
      volumeSol: asOptionalNumber(item["volumeSol"] ?? item["volume_sol"]),
      tradesCount: asOptionalNumber(
        item["tradesCount"] ?? item["trades_count"] ?? item["tradeCount"],
      ),
    });
  }
  return parsed;
}

export function validatePumpFunPositions(raw: unknown): PumpFunWalletPosition[] | null {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["positions"])
      ? raw["positions"]
      : null;
  if (!list) return null;

  const parsed: PumpFunWalletPosition[] = [];
  for (const item of list) {
    if (!isRecord(item)) return null;
    const mint = asOptionalString(item["mint"] ?? item["tokenMint"] ?? item["coinMint"]);
    const symbol = asOptionalString(item["symbol"] ?? item["tokenSymbol"]) ?? "UNKNOWN";
    const tokenAmount = asOptionalNumber(
      item["tokenAmount"] ?? item["amount"] ?? item["balance"] ?? item["tokenBalance"],
    );
    if (!mint || tokenAmount === null) return null;
    parsed.push({
      mint,
      symbol,
      tokenAmount,
      estimatedValueSol: asOptionalNumber(
        item["estimatedValueSol"] ?? item["value_sol"] ?? item["valueSol"],
      ),
    });
  }
  return parsed;
}

export function validatePumpFunTradesPage(raw: unknown): PumpFunTradeHistoryPage | null {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["trades"])
      ? raw["trades"]
      : null;
  if (!list) return null;

  const parsed: PumpFunWalletTrade[] = [];
  for (const item of list) {
    if (!isRecord(item)) return null;
    const txSignature = asOptionalString(
      item["txSignature"] ?? item["signature"] ?? item["tx_signature"] ?? item["txHash"],
    );
    const mint = asOptionalString(item["mint"] ?? item["tokenMint"] ?? item["coinMint"]);
    const sideRaw = asOptionalString(item["side"] ?? item["type"])?.toUpperCase();
    const slot = asOptionalNumber(item["slot"] ?? item["blockSlot"]) ?? 0;
    const solAmount = asOptionalNumber(
      item["solAmount"] ?? item["sol_amount"] ?? item["quoteAmount"],
    );
    const tokenAmount = asOptionalNumber(
      item["tokenAmount"] ?? item["token_amount"] ?? item["baseAmount"],
    );
    const tsRaw = item["timestamp"] ?? item["blockTime"] ?? item["createdAt"];
    const timestamp =
      typeof tsRaw === "string" && tsRaw.trim().length > 0
        ? tsRaw.trim()
        : typeof tsRaw === "number" && Number.isFinite(tsRaw)
          ? new Date(tsRaw > 1e12 ? tsRaw : tsRaw * 1000).toISOString()
          : null;

    if (
      !txSignature ||
      !mint ||
      (sideRaw !== "BUY" && sideRaw !== "SELL") ||
      solAmount === null ||
      tokenAmount === null ||
      !timestamp
    ) {
      return null;
    }

    parsed.push({
      txSignature,
      slot,
      timestamp,
      mint,
      symbol: asOptionalString(item["symbol"] ?? item["tokenSymbol"]),
      side: sideRaw,
      solAmount,
      tokenAmount,
    });
  }

  const nextCursor = isRecord(raw) ? asOptionalString(raw["nextCursor"] ?? raw["next_cursor"]) : null;
  return { trades: parsed, nextCursor };
}

export function validatePumpFunTrades(raw: unknown): PumpFunWalletTrade[] | null {
  const page = validatePumpFunTradesPage(raw);
  return page ? page.trades : null;
}

export function parseRetryAfterMs(
  headerValue: string | null,
  fallbackMs: number,
  maxMs: number,
): number {
  if (!headerValue) return Math.min(fallbackMs, maxMs);
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.max(0, Math.round(seconds * 1000)), maxMs);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), maxMs);
  }
  return Math.min(fallbackMs, maxMs);
}

function parseRateLimitHeaders(
  headers: Headers,
  configuredDefaults: PumpFunRateLimitConfig,
  retryAfterMs: number | null,
): PumpFunRateLimitState {
  const limitRaw = headers.get("X-RateLimit-Limit");
  const remainingRaw = headers.get("X-RateLimit-Remaining");
  const resetRaw = headers.get("X-RateLimit-Reset");

  const limit = limitRaw !== null && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : null;
  const remaining =
    remainingRaw !== null && Number.isFinite(Number(remainingRaw)) ? Number(remainingRaw) : null;

  let resetAt: string | null = null;
  if (resetRaw) {
    const num = Number(resetRaw);
    if (Number.isFinite(num) && num > 0) {
      resetAt = new Date(num > 1e12 ? num : num * 1000).toISOString();
    } else if (!Number.isNaN(Date.parse(resetRaw))) {
      resetAt = new Date(Date.parse(resetRaw)).toISOString();
    }
  }

  return {
    limit,
    remaining,
    resetAt,
    retryAfterMs,
    configuredDefaults,
  };
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  rateLimit: PumpFunRateLimitState;
}

export interface PumpFunAdapter {
  readonly id: "pumpfun";
  readonly monthlyCostEur: 0;
  getStatus(): PumpFunSourceStatus;
  checkHealth(): Promise<PumpFunResult<{ reachable: boolean; latencyMs: number }>>;
  getProfile(walletAddress: string): Promise<PumpFunResult<PumpFunProfile>>;
  getProfilesBatch(walletAddresses: string[]): Promise<PumpFunResult<PumpFunProfile[]>>;
  getLeaderboard(
    limit?: number,
    period?: PumpFunLeaderboardPeriod,
  ): Promise<PumpFunResult<PumpFunLeaderboardEntry[]>>;
  getWalletPositions(walletAddress: string): Promise<PumpFunResult<PumpFunWalletPosition[]>>;
  getWalletTradeHistory(
    walletAddress: string,
    limit?: number,
    cursor?: string | null,
  ): Promise<PumpFunResult<PumpFunWalletTrade[]>>;
  getWalletTradeHistoryPage(
    walletAddress: string,
    options?: { limit?: number; cursor?: string | null; since?: string | null },
  ): Promise<PumpFunResult<PumpFunTradeHistoryPage>>;
}

export class PumpFunDeveloperApiAdapter implements PumpFunAdapter {
  public readonly id = "pumpfun" as const;
  public readonly monthlyCostEur = 0 as const;

  private readonly baseUrl: string;
  private readonly serverApiKey: string | null;
  private readonly isBrowserRuntime: boolean;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly cacheTtlMs: number;
  private readonly rateLimitConfig: PumpFunRateLimitConfig;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;

  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private status: PumpFunSourceStatus;

  constructor(config: PumpFunAdapterConfig = {}) {
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.serverApiKey = config.serverApiKey?.trim() || null;
    this.isBrowserRuntime = config.isBrowserRuntime ?? false;
    this.timeoutMs = Math.max(config.timeoutMs ?? 10_000, 50);
    this.maxRetries = Math.min(Math.max(config.maxRetries ?? 2, 0), 5);
    this.baseBackoffMs = Math.max(config.baseBackoffMs ?? 250, 10);
    this.maxBackoffMs = Math.max(config.maxBackoffMs ?? 5000, this.baseBackoffMs);
    this.cacheTtlMs = Math.max(config.cacheTtlMs ?? 15_000, 0);
    this.rateLimitConfig = {
      requestsPerSecond:
        config.rateLimitConfig?.requestsPerSecond ?? DEFAULT_PUMPFUN_RATE_LIMITS.requestsPerSecond,
      bucketSize: config.rateLimitConfig?.bucketSize ?? DEFAULT_PUMPFUN_RATE_LIMITS.bucketSize,
      dailyBudget: config.rateLimitConfig?.dailyBudget ?? DEFAULT_PUMPFUN_RATE_LIMITS.dailyBudget,
    };
    this.fetchFn = config.fetchFn ?? fetch;
    this.sleepFn =
      config.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nowFn = config.nowFn ?? (() => Date.now());

    // Never pretend API is connected/available until an authenticated request succeeds.
    this.status = {
      id: "pumpfun",
      providerStatus: "NOT_CONFIGURED",
      availability: this.serverApiKey && !this.isBrowserRuntime ? "unverified" : "unconfigured",
      lastSuccessfulSyncAt: null,
      lastError: this.serverApiKey
        ? null
        : "Server-side Pump.fun API key not configured (PUMPFUN_API_KEY).",
      lastLatencyMs: null,
      rateLimit: {
        limit: null,
        remaining: null,
        resetAt: null,
        retryAfterMs: null,
        configuredDefaults: this.rateLimitConfig,
      },
      monthlyCostEur: 0,
    };
  }

  public getStatus(): PumpFunSourceStatus {
    return {
      ...this.status,
      rateLimit: { ...this.status.rateLimit },
    };
  }

  public clearCache(): void {
    this.cache.clear();
  }

  private async requestJson<T>(
    method: "GET" | "POST",
    path: string,
    validator: (raw: unknown) => T | null,
    body?: Record<string, unknown>,
    options: { bypassCache?: boolean } = {},
  ): Promise<PumpFunResult<T>> {
    if (this.isBrowserRuntime) {
      const message =
        "SECURITY BLOCK: Pump.fun API credentials must remain server-side and never run directly in the browser.";
      this.status = {
        ...this.status,
        providerStatus: "NOT_CONFIGURED",
        availability: "unconfigured",
        lastError: message,
      };
      return { ok: false, error: { code: "FRONTEND_KEY_FORBIDDEN", message } };
    }

    if (!this.serverApiKey) {
      const message =
        "Pump.fun Developer API key is missing. Set PUMPFUN_API_KEY in your server environment.";
      this.status = {
        ...this.status,
        providerStatus: "NOT_CONFIGURED",
        availability: "unconfigured",
        lastError: message,
      };
      return { ok: false, error: { code: "MISSING_CREDENTIALS", message } };
    }

    const cacheKey = `${method}:${path}:${body ? JSON.stringify(body) : ""}`;
    if (!options.bypassCache && this.cacheTtlMs > 0) {
      const hit = this.cache.get(cacheKey);
      if (hit && hit.expiresAt > this.nowFn()) {
        return {
          ok: true,
          data: hit.value as T,
          cached: true,
          rateLimit: hit.rateLimit,
        };
      }
    }

    const url = `${this.baseUrl}${path}`;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const startedAt = this.nowFn();
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      let timedOut = false;
      const timer = controller
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, this.timeoutMs)
        : null;

      try {
        const headers: Record<string, string> = {
          Accept: "application/json",
          Authorization: `Bearer ${this.serverApiKey}`,
        };
        if (method === "POST") {
          headers["Content-Type"] = "application/json";
        }

        const res = await this.fetchFn(url, {
          method,
          headers,
          body: method === "POST" && body ? JSON.stringify(body) : undefined,
          signal: controller?.signal,
        });
        if (timer) clearTimeout(timer);

        const latencyMs = Math.max(1, this.nowFn() - startedAt);
        const degraded = res.headers.get("X-Degraded") === "true";

        if (res.status === 401) {
          const message =
            "Pump.fun API returned 401 Unauthorized. Verify server-side PUMPFUN_API_KEY.";
          this.status = {
            ...this.status,
            providerStatus: "ERROR",
            availability: "unavailable",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return { ok: false, error: { code: "UNAUTHORIZED", httpStatus: 401, message } };
        }

        if (res.status === 403) {
          const message =
            "Pump.fun API returned 403 Forbidden. Endpoint or scope not approved for this API key.";
          this.status = {
            ...this.status,
            providerStatus: "ERROR",
            availability: "unavailable",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return { ok: false, error: { code: "FORBIDDEN", httpStatus: 403, message } };
        }

        if (res.status === 404) {
          const message = `Pump.fun API returned 404 Not Found for ${path}.`;
          return { ok: false, error: { code: "NOT_FOUND", httpStatus: 404, message } };
        }

        if (res.status === 429) {
          const backoffMs = this.baseBackoffMs * Math.pow(2, attempt);
          const retryAfterMs = parseRetryAfterMs(
            res.headers.get("Retry-After"),
            backoffMs,
            this.maxBackoffMs,
          );
          const rateLimit = parseRateLimitHeaders(res.headers, this.rateLimitConfig, retryAfterMs);
          this.status = { ...this.status, rateLimit, lastLatencyMs: latencyMs };

          if (attempt < this.maxRetries) {
            await this.sleepFn(retryAfterMs);
            continue;
          }
          const message =
            "Pump.fun API rate limit exceeded (HTTP 429). Respecting Retry-After backoff.";
          this.status = {
            ...this.status,
            providerStatus: "ERROR",
            availability: "rate_limited",
            lastLatencyMs: latencyMs,
            lastError: message,
            rateLimit,
          };
          return {
            ok: false,
            rateLimit,
            error: { code: "RATE_LIMITED", httpStatus: 429, message, retryAfterMs },
          };
        }

        if (res.status >= 500) {
          const backoffMs = Math.min(this.baseBackoffMs * Math.pow(2, attempt), this.maxBackoffMs);
          if (attempt < this.maxRetries) {
            await this.sleepFn(backoffMs);
            continue;
          }
          const message = `Pump.fun API server error (HTTP ${res.status}).`;
          this.status = {
            ...this.status,
            providerStatus: "ERROR",
            availability: "unavailable",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return {
            ok: false,
            error: { code: "SERVER_ERROR", httpStatus: res.status, message, degraded },
          };
        }

        const rateLimit = parseRateLimitHeaders(res.headers, this.rateLimitConfig, null);
        const raw: unknown = await res.json();
        const validated = validator(raw);
        if (validated === null) {
          const message = `Pump.fun API returned unexpected schema for ${path}.`;
          this.status = {
            ...this.status,
            providerStatus: "ERROR",
            availability: "degraded",
            lastLatencyMs: latencyMs,
            lastError: message,
            rateLimit,
          };
          return {
            ok: false,
            rateLimit,
            error: { code: "INVALID_SCHEMA", httpStatus: res.status, message },
          };
        }

        this.status = {
          id: "pumpfun",
          providerStatus: "CONNECTED",
          availability: degraded ? "degraded" : "available",
          lastSuccessfulSyncAt: new Date(this.nowFn()).toISOString(),
          lastLatencyMs: latencyMs,
          lastError: degraded ? "API responded with X-Degraded header." : null,
          rateLimit,
          monthlyCostEur: 0,
        };

        if (this.cacheTtlMs > 0) {
          this.cache.set(cacheKey, {
            value: validated,
            expiresAt: this.nowFn() + this.cacheTtlMs,
            rateLimit,
          });
        }

        return { ok: true, data: validated, cached: false, rateLimit };
      } catch (err) {
        if (timer) clearTimeout(timer);
        const backoffMs = Math.min(this.baseBackoffMs * Math.pow(2, attempt), this.maxBackoffMs);
        if (attempt < this.maxRetries) {
          await this.sleepFn(backoffMs);
          continue;
        }
        const isAbort =
          timedOut ||
          (err instanceof Error &&
            (err.name === "AbortError" || err.message.toLowerCase().includes("abort")));
        const message = isAbort
          ? `Pump.fun API request timed out after ${this.timeoutMs}ms.`
          : err instanceof Error
            ? `Network error: ${err.message}`
            : "Network error reaching Pump.fun API.";
        this.status = {
          ...this.status,
          providerStatus: "ERROR",
          availability: "unavailable",
          lastError: message,
        };
        return {
          ok: false,
          error: { code: isAbort ? "TIMEOUT" : "NETWORK_ERROR", message },
        };
      }
    }

    return {
      ok: false,
      error: { code: "NETWORK_ERROR", message: "Bounded retry budget exhausted." },
    };
  }

  /**
   * Performs a real lightweight authenticated health check against `GET /pnl-leaderboard?period=daily&limit=1`
   * (bypassing response cache) to verify server-side credentials and upstream reachability.
   */
  public async checkHealth(): Promise<PumpFunResult<{ reachable: boolean; latencyMs: number }>> {
    const startedAt = this.nowFn();
    const res = await this.requestJson(
      "GET",
      "/pnl-leaderboard?period=daily&limit=1",
      validatePumpFunLeaderboard,
      undefined,
      { bypassCache: true },
    );
    const latencyMs = Math.max(1, this.nowFn() - startedAt);
    if (!res.ok) {
      return { ok: false, rateLimit: res.rateLimit, error: res.error };
    }
    return {
      ok: true,
      data: { reachable: true, latencyMs },
      rateLimit: res.rateLimit,
    };
  }

  public async getProfile(walletAddress: string): Promise<PumpFunResult<PumpFunProfile>> {
    return this.requestJson(
      "GET",
      `/users/${encodeURIComponent(walletAddress)}`,
      validatePumpFunProfile,
    );
  }

  /** Uses official `POST /users/batch` (max 100 addresses per request). */
  public async getProfilesBatch(
    walletAddresses: string[],
  ): Promise<PumpFunResult<PumpFunProfile[]>> {
    const unique = Array.from(new Set(walletAddresses.map((a) => a.trim()).filter(Boolean))).slice(
      0,
      MAX_BATCH_ADDRESSES,
    );
    if (unique.length === 0) {
      return { ok: true, data: [] };
    }
    return this.requestJson("POST", "/users/batch", validatePumpFunProfileBatch, {
      addresses: unique,
    });
  }

  public async getLeaderboard(
    limit = 25,
    period: PumpFunLeaderboardPeriod = "daily",
  ): Promise<PumpFunResult<PumpFunLeaderboardEntry[]>> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 50);
    return this.requestJson(
      "GET",
      `/pnl-leaderboard?period=${encodeURIComponent(period)}&limit=${safeLimit}`,
      validatePumpFunLeaderboard,
    );
  }

  public async getWalletPositions(
    walletAddress: string,
  ): Promise<PumpFunResult<PumpFunWalletPosition[]>> {
    return this.requestJson(
      "GET",
      `/user-portfolio/${encodeURIComponent(walletAddress)}`,
      validatePumpFunPositions,
    );
  }

  public async getWalletTradeHistoryPage(
    walletAddress: string,
    options: { limit?: number; cursor?: string | null; since?: string | null } = {},
  ): Promise<PumpFunResult<PumpFunTradeHistoryPage>> {
    const safeLimit = Math.min(Math.max(1, Math.floor(options.limit ?? 50)), 100);
    const params = new URLSearchParams({ limit: String(safeLimit) });
    if (options.cursor) params.set("cursor", options.cursor);
    if (options.since) params.set("since", options.since);
    return this.requestJson(
      "GET",
      `/user-trades/${encodeURIComponent(walletAddress)}?${params.toString()}`,
      validatePumpFunTradesPage,
    );
  }

  public async getWalletTradeHistory(
    walletAddress: string,
    limit = 50,
    cursor?: string | null,
  ): Promise<PumpFunResult<PumpFunWalletTrade[]>> {
    const res = await this.getWalletTradeHistoryPage(walletAddress, { limit, cursor });
    if (!res.ok || !res.data) {
      return { ok: false, rateLimit: res.rateLimit, error: res.error };
    }
    return {
      ok: true,
      data: res.data.trades,
      cached: res.cached,
      rateLimit: res.rateLimit,
    };
  }
}

/** Browser-safe read-only status stub (never holds API credentials). */
export const PUMPFUN_FRONTEND_STATUS: PumpFunSourceStatus = Object.freeze({
  id: "pumpfun",
  providerStatus: "NOT_CONFIGURED",
  availability: "unconfigured",
  lastSuccessfulSyncAt: null,
  lastLatencyMs: null,
  lastError:
    "Server-side Pump.fun Developer API key (PUMPFUN_API_KEY) is not connected. Never expose keys via VITE_*.",
  rateLimit: {
    limit: null,
    remaining: null,
    resetAt: null,
    retryAfterMs: null,
    configuredDefaults: DEFAULT_PUMPFUN_RATE_LIMITS,
  },
  monthlyCostEur: 0,
});
