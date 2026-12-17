/**
 * Independent FOMO Adapter Interface, Phase 2 Assessment & Phase 4 Read-Only Adapter.
 *
 * Official Verification (Dec 2026):
 * - fomo.family (Fomo Labs) does NOT publish an official public developer API,
 *   public API-key issuance flow, or authorized automated endpoints.
 * - Therefore, FOMO remains DISABLED by default unless an operator explicitly configures
 *   a legitimate, authorized server-side API endpoint + API key (`FOMO_API_ENABLED=true`,
 *   `FOMO_API_BASE_URL`, `FOMO_API_KEY`).
 * - A FOMO username/handle NEVER automatically identifies a Solana wallet: wallet
 *   addresses are accepted only when `walletAssociationVerified === true` AND the
 *   address passes `isValidSolanaPublicKey()`.
 * - Strictly READ-ONLY, €0 budget, never fabricates signals.
 */

import type { ProviderHealthStatus } from "../pumpfun";
import { isValidSolanaPublicKey } from "../../wallet-security";

export interface FomoSignalSnapshot {
  signalId: string;
  traderHandle: string;
  /** Optional transaction signature if supplied by an authorized upstream feed. */
  txSignature?: string | null;
  walletAddress: string | null;
  walletAssociationVerified: boolean;
  tokenMint: string;
  tokenSymbol?: string | null;
  side: "BUY" | "SELL";
  amountSol?: number | null;
  partialSellPct: number | null;
  observedAt: string;
}

export interface FomoSourceAssessment {
  provider: "FOMO";
  integrationStatus: "not_verified_do_not_enable";
  officialApiAvailable: "unverified_none_published";
  thirdPartyOptions: string;
  requiredCredentials: string;
  freeTierAvailable: "unverified";
  quotasAndRateLimits: string;
  reliableWalletMapping: string;
  partialSellDetection: string;
  monthlyCostEur: 0;
  recommendation: string;
}

export const FOMO_PHASE2_ASSESSMENT: FomoSourceAssessment = Object.freeze({
  provider: "FOMO",
  integrationStatus: "not_verified_do_not_enable",
  officialApiAvailable: "unverified_none_published",
  thirdPartyOptions:
    "Unofficial third-party services exist in the ecosystem, but fomo.family has no official public developer API and paid services violate the €0 budget.",
  requiredCredentials:
    "No official fomo.family developer portal or public API key flow exists. Adapter stays DISABLED unless valid authorized server-side credentials are explicitly configured.",
  freeTierAvailable: "unverified",
  quotasAndRateLimits: "Undocumented / unavailable without an official fomo.family API specification.",
  reliableWalletMapping:
    "Social handles cannot be assumed to map 1:1 to a single Solana execution wallet unless explicitly verified on-chain or signed.",
  partialSellDetection:
    "Accurate partial-sell detection requires verified on-chain Solana swap parsing per wallet; social feed summaries alone are insufficient.",
  monthlyCostEur: 0,
  recommendation:
    "Keep FOMO disabled by default until an official API is published or valid authorized server-side credentials are configured; always verify wallet mappings before ingestion.",
});

export type FomoErrorCode =
  | "PROVIDER_DISABLED"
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

export interface FomoResult<T> {
  ok: boolean;
  data?: T;
  error?: {
    code: FomoErrorCode;
    httpStatus?: number;
    message: string;
    retryAfterMs?: number;
  };
}

export interface FomoProviderStatus {
  id: "fomo";
  providerStatus: ProviderHealthStatus;
  enabled: boolean;
  configured: boolean;
  lastSuccessfulSyncAt: string | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  monthlyCostEur: 0;
}

export interface FomoReadOnlyAdapterConfig {
  /** Must be explicitly true to enable requests; defaults to false (DISABLED). */
  enabled?: boolean;
  /** Authorized HTTPS API base URL (server-side config only). */
  baseUrl?: string | null;
  /** Server-side API key ONLY. Never pass a VITE_* browser variable here. */
  serverApiKey?: string | null;
  /** Guard flag: set true in browser contexts to forbid direct client-side key usage. */
  isBrowserRuntime?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asOptionalNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function parseRetryAfter(headerValue: string | null, fallbackMs: number, maxMs: number): number {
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

/**
 * Validates raw FOMO signal payloads.
 * CRITICAL: Never assumes a FOMO handle identifies a Solana wallet.
 * `walletAssociationVerified` is true ONLY when explicitly confirmed AND `walletAddress`
 * is a valid Solana public key.
 */
export function validateFomoSignals(raw: unknown): FomoSignalSnapshot[] | null {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["signals"])
      ? raw["signals"]
      : isRecord(raw) && Array.isArray(raw["items"])
        ? raw["items"]
        : null;
  if (!list) return null;

  const parsed: FomoSignalSnapshot[] = [];
  for (const item of list) {
    if (!isRecord(item)) return null;
    const signalId = asOptionalString(item["signalId"] ?? item["id"]);
    const traderHandle = asOptionalString(item["traderHandle"] ?? item["handle"] ?? item["username"]);
    const tokenMint = asOptionalString(item["tokenMint"] ?? item["mint"]);
    const sideRaw = asOptionalString(item["side"])?.toUpperCase();
    const observedAt = asOptionalString(item["observedAt"] ?? item["timestamp"]);

    if (!signalId || !traderHandle || !tokenMint || (sideRaw !== "BUY" && sideRaw !== "SELL") || !observedAt) {
      return null;
    }

    const rawWallet = asOptionalString(item["walletAddress"] ?? item["wallet"]);
    const validWallet = rawWallet && isValidSolanaPublicKey(rawWallet) ? rawWallet : null;
    const explicitlyVerified = item["walletAssociationVerified"] === true;

    parsed.push({
      signalId,
      traderHandle,
      txSignature: asOptionalString(item["txSignature"] ?? item["signature"]),
      walletAddress: validWallet,
      // Strict guard: handle alone NEVER counts as a verified Solana wallet
      walletAssociationVerified: Boolean(validWallet && explicitlyVerified),
      tokenMint,
      tokenSymbol: asOptionalString(item["tokenSymbol"] ?? item["symbol"]),
      side: sideRaw,
      amountSol: asOptionalNumber(item["amountSol"] ?? item["solAmount"]),
      partialSellPct: asOptionalNumber(item["partialSellPct"]),
      observedAt,
    });
  }
  return parsed;
}

/**
 * Filters FOMO signals to ONLY those with an explicitly verified Solana wallet
 * association and valid public key. Unverified handle-only signals are excluded.
 */
export function extractVerifiedFomoWalletSignals(
  signals: FomoSignalSnapshot[],
): Array<FomoSignalSnapshot & { walletAddress: string; walletAssociationVerified: true }> {
  return signals.filter(
    (s): s is FomoSignalSnapshot & { walletAddress: string; walletAssociationVerified: true } =>
      s.walletAssociationVerified === true &&
      typeof s.walletAddress === "string" &&
      isValidSolanaPublicKey(s.walletAddress),
  );
}

export interface FomoAdapter {
  readonly id: "fomo";
  readonly status: "unverified_stub" | "active";
  readonly monthlyCostEur: 0;
  getAssessment(): FomoSourceAssessment;
  fetchRecentSignals(): Promise<FomoSignalSnapshot[]>;
}

/** Phase 2/4 safe default stub (disabled, returns empty array, never fabricates data). */
export class FomoUnverifiedStubAdapter implements FomoAdapter {
  public readonly id = "fomo" as const;
  public readonly status = "unverified_stub" as const;
  public readonly monthlyCostEur = 0 as const;

  public getAssessment(): FomoSourceAssessment {
    return FOMO_PHASE2_ASSESSMENT;
  }

  public async fetchRecentSignals(): Promise<FomoSignalSnapshot[]> {
    return [];
  }
}

/**
 * Phase 4 Read-Only FOMO Provider Adapter.
 * Stays DISABLED by default unless `enabled: true` AND valid server-side `baseUrl` + `serverApiKey`
 * are provided. Never runs with credentials in the browser and never fabricates data.
 */
export class FomoReadOnlyAdapter implements FomoAdapter {
  public readonly id = "fomo" as const;
  public readonly monthlyCostEur = 0 as const;

  private readonly enabled: boolean;
  private readonly baseUrl: string | null;
  private readonly serverApiKey: string | null;
  private readonly isBrowserRuntime: boolean;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;

  private providerState: FomoProviderStatus;

  constructor(config: FomoReadOnlyAdapterConfig = {}) {
    this.enabled = config.enabled === true;
    const rawBaseUrl = config.baseUrl?.trim() || null;
    this.baseUrl =
      rawBaseUrl && rawBaseUrl.toLowerCase().startsWith("https://")
        ? rawBaseUrl.replace(/\/+$/, "")
        : null;
    this.serverApiKey = config.serverApiKey?.trim() || null;
    this.isBrowserRuntime = config.isBrowserRuntime ?? false;
    this.timeoutMs = Math.max(config.timeoutMs ?? 8_000, 50);
    this.maxRetries = Math.min(Math.max(config.maxRetries ?? 1, 0), 3);
    this.baseBackoffMs = Math.max(config.baseBackoffMs ?? 250, 10);
    this.maxBackoffMs = Math.max(config.maxBackoffMs ?? 4_000, this.baseBackoffMs);
    this.fetchFn = config.fetchFn ?? fetch;
    this.sleepFn =
      config.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nowFn = config.nowFn ?? (() => Date.now());

    const configured = Boolean(this.baseUrl && this.serverApiKey && !this.isBrowserRuntime);
    const initialStatus: ProviderHealthStatus = !this.enabled
      ? "DISABLED"
      : !configured
        ? "NOT_CONFIGURED"
        : "NOT_CONFIGURED"; // Never claims CONNECTED before a real authenticated response succeeds

    this.providerState = {
      id: "fomo",
      providerStatus: initialStatus,
      enabled: this.enabled,
      configured,
      lastSuccessfulSyncAt: null,
      lastLatencyMs: null,
      lastError: !this.enabled
        ? "FOMO provider is disabled (fomo.family has no official public developer API)."
        : !configured
          ? "FOMO API credentials or HTTPS base URL are not configured server-side."
          : null,
      monthlyCostEur: 0,
    };
  }

  public get status(): "unverified_stub" | "active" {
    return this.providerState.providerStatus === "CONNECTED" ? "active" : "unverified_stub";
  }

  public getAssessment(): FomoSourceAssessment {
    return FOMO_PHASE2_ASSESSMENT;
  }

  public getStatus(): FomoProviderStatus {
    return { ...this.providerState };
  }

  private async requestJson<T>(
    path: string,
    validator: (raw: unknown) => T | null,
  ): Promise<FomoResult<T>> {
    if (this.isBrowserRuntime) {
      const message =
        "SECURITY BLOCK: FOMO API credentials must remain server-side and never run in the browser.";
      this.providerState = { ...this.providerState, providerStatus: "DISABLED", lastError: message };
      return { ok: false, error: { code: "FRONTEND_KEY_FORBIDDEN", message } };
    }

    if (!this.enabled) {
      const message =
        "FOMO provider is DISABLED. No official fomo.family public API is verified; enable only with authorized server-side credentials.";
      this.providerState = { ...this.providerState, providerStatus: "DISABLED", lastError: message };
      return { ok: false, error: { code: "PROVIDER_DISABLED", message } };
    }

    if (!this.baseUrl || !this.serverApiKey) {
      const message =
        "FOMO server-side credentials are missing (set FOMO_API_BASE_URL and FOMO_API_KEY in Worker secrets).";
      this.providerState = {
        ...this.providerState,
        providerStatus: "NOT_CONFIGURED",
        lastError: message,
      };
      return { ok: false, error: { code: "MISSING_CREDENTIALS", message } };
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
        const res = await this.fetchFn(url, {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${this.serverApiKey}`,
          },
          signal: controller?.signal,
        });
        if (timer) clearTimeout(timer);
        const latencyMs = Math.max(1, this.nowFn() - startedAt);

        if (res.status === 401) {
          const message = "FOMO API returned 401 Unauthorized. Verify server-side FOMO_API_KEY.";
          this.providerState = {
            ...this.providerState,
            providerStatus: "ERROR",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return { ok: false, error: { code: "UNAUTHORIZED", httpStatus: 401, message } };
        }

        if (res.status === 403) {
          const message = "FOMO API returned 403 Forbidden.";
          this.providerState = {
            ...this.providerState,
            providerStatus: "ERROR",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return { ok: false, error: { code: "FORBIDDEN", httpStatus: 403, message } };
        }

        if (res.status === 404) {
          const message = `FOMO API returned 404 Not Found for ${path}.`;
          this.providerState = {
            ...this.providerState,
            providerStatus: "ERROR",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return { ok: false, error: { code: "NOT_FOUND", httpStatus: 404, message } };
        }

        if (res.status === 429) {
          const backoffMs = this.baseBackoffMs * Math.pow(2, attempt);
          const retryAfterMs = parseRetryAfter(
            res.headers.get("Retry-After"),
            backoffMs,
            this.maxBackoffMs,
          );
          if (attempt < this.maxRetries) {
            await this.sleepFn(retryAfterMs);
            continue;
          }
          const message = "FOMO API rate limit exceeded (HTTP 429).";
          this.providerState = {
            ...this.providerState,
            providerStatus: "ERROR",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return {
            ok: false,
            error: { code: "RATE_LIMITED", httpStatus: 429, message, retryAfterMs },
          };
        }

        if (res.status >= 500) {
          const backoffMs = Math.min(this.baseBackoffMs * Math.pow(2, attempt), this.maxBackoffMs);
          if (attempt < this.maxRetries) {
            await this.sleepFn(backoffMs);
            continue;
          }
          const message = `FOMO API server error (HTTP ${res.status}).`;
          this.providerState = {
            ...this.providerState,
            providerStatus: "ERROR",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return { ok: false, error: { code: "SERVER_ERROR", httpStatus: res.status, message } };
        }

        const raw: unknown = await res.json();
        const validated = validator(raw);
        if (validated === null) {
          const message = `FOMO API returned unexpected schema for ${path}.`;
          this.providerState = {
            ...this.providerState,
            providerStatus: "ERROR",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return { ok: false, error: { code: "INVALID_SCHEMA", httpStatus: res.status, message } };
        }

        this.providerState = {
          ...this.providerState,
          providerStatus: "CONNECTED",
          lastSuccessfulSyncAt: new Date(this.nowFn()).toISOString(),
          lastLatencyMs: latencyMs,
          lastError: null,
        };
        return { ok: true, data: validated };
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
          ? `FOMO API request timed out after ${this.timeoutMs}ms.`
          : err instanceof Error
            ? `Network error: ${err.message}`
            : "Network error reaching FOMO API.";
        this.providerState = {
          ...this.providerState,
          providerStatus: "ERROR",
          lastError: message,
        };
        return { ok: false, error: { code: isAbort ? "TIMEOUT" : "NETWORK_ERROR", message } };
      }
    }

    return { ok: false, error: { code: "NETWORK_ERROR", message: "Retry budget exhausted." } };
  }

  public async fetchRecentSignalsResult(limit = 25): Promise<FomoResult<FomoSignalSnapshot[]>> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 50);
    return this.requestJson(`/signals?limit=${safeLimit}`, validateFomoSignals);
  }

  public async fetchRecentSignals(): Promise<FomoSignalSnapshot[]> {
    const res = await this.fetchRecentSignalsResult(25);
    return res.ok && res.data ? res.data : [];
  }

  public async checkHealth(): Promise<FomoResult<{ reachable: boolean; latencyMs: number }>> {
    const startedAt = this.nowFn();
    const res = await this.fetchRecentSignalsResult(1);
    const latencyMs = Math.max(1, this.nowFn() - startedAt);
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    return { ok: true, data: { reachable: true, latencyMs } };
  }
}
