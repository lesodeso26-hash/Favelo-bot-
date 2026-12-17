/**
 * Modular Read-Only Solana Blockchain RPC Adapter (Phase 3).
 *
 * Reference: https://solana.com/developers/docs/rpc
 *
 * Security & Reliability Rules:
 * - Strictly READ-ONLY: zero transaction signing, zero sendTransaction, zero private keys.
 * - Uses `finalized` commitment by default for confirmed trader activity and distinguishes
 *   provisional (`confirmed` / `processed`) observations from `finalized` transactions.
 * - Treats public Solana RPC endpoints as development/testing infrastructure, never
 *   guaranteed production infrastructure.
 * - Implements HTTP 429 (`Retry-After`), bounded retries with exponential backoff,
 *   response validation, and connection telemetry.
 */

export type SolanaCommitment = "processed" | "confirmed" | "finalized";

export interface SolanaSignatureInfo {
  signature: string;
  slot: number;
  blockTime: number | null;
  confirmationStatus: SolanaCommitment | null;
  err: unknown;
  memo: string | null;
}

export interface SolanaTokenBalanceDelta {
  mint: string;
  owner: string;
  decimals: number;
  preAmount: number;
  postAmount: number;
  deltaAmount: number;
}

export interface ParsedSolanaTransaction {
  signature: string;
  slot: number;
  blockTime: number | null;
  timestampIso: string | null;
  finality: SolanaCommitment;
  succeeded: boolean;
  feeLamports: number;
  walletAddress: string;
  /** Net SOL change for the tracked wallet (post - pre, in SOL). */
  solDelta: number;
  /** SOL change excluding transaction fee if the tracked wallet was fee payer. */
  solDeltaExcludingFee: number;
  isFeePayer: boolean;
  tokenDeltas: SolanaTokenBalanceDelta[];
}

export type SolanaRpcErrorCode =
  | "FORBIDDEN_METHOD"
  | "RATE_LIMITED"
  | "RPC_ERROR"
  | "INVALID_SCHEMA"
  | "NETWORK_ERROR"
  | "NOT_FOUND";

export interface SolanaRpcResult<T> {
  ok: boolean;
  data?: T;
  latencyMs?: number;
  error?: {
    code: SolanaRpcErrorCode;
    httpStatus?: number;
    rpcCode?: number;
    message: string;
    retryAfterMs?: number;
  };
}

export interface SolanaRpcStatus {
  id: "solana-rpc";
  endpoint: string;
  isPublicDevEndpoint: boolean;
  availability: "unverified" | "available" | "rate_limited" | "degraded" | "unavailable";
  lastSuccessfulSyncAt: string | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  websocketSupported: boolean;
  monthlyCostEur: 0;
}

export interface SolanaRpcAdapterConfig {
  /** Endpoint URL (e.g. `/api/solana/rpc` Worker proxy or `https://api.mainnet-beta.solana.com`). */
  endpoint?: string;
  wsEndpoint?: string | null;
  defaultCommitment?: SolanaCommitment;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
}

export const DEFAULT_PUBLIC_SOLANA_RPC_ENDPOINT = "https://api.mainnet-beta.solana.com";
const LAMPORTS_PER_SOL = 1_000_000_000;

const READONLY_METHODS = new Set<string>([
  "getHealth",
  "getSlot",
  "getSignaturesForAddress",
  "getTransaction",
  "getBalance",
  "getTokenAccountsByOwner",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asCommitment(value: unknown): SolanaCommitment | null {
  if (value === "finalized" || value === "confirmed" || value === "processed") {
    return value;
  }
  return null;
}

function parseRetryAfterHeader(header: string | null, fallbackMs: number, maxMs: number): number {
  if (!header) return Math.min(fallbackMs, maxMs);
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.max(0, Math.round(seconds * 1000)), maxMs);
  }
  const dateMs = Date.parse(header);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), maxMs);
  }
  return Math.min(fallbackMs, maxMs);
}

export function validateSignaturesResponse(raw: unknown): SolanaSignatureInfo[] | null {
  if (!Array.isArray(raw)) return null;
  const parsed: SolanaSignatureInfo[] = [];
  for (const item of raw) {
    if (!isRecord(item)) return null;
    const signature = typeof item["signature"] === "string" ? item["signature"].trim() : "";
    const slot = asNumber(item["slot"]);
    if (!signature || slot === null) return null;
    parsed.push({
      signature,
      slot,
      blockTime: asNumber(item["blockTime"]),
      confirmationStatus: asCommitment(item["confirmationStatus"]),
      err: item["err"] ?? null,
      memo: typeof item["memo"] === "string" ? item["memo"] : null,
    });
  }
  return parsed;
}

/**
 * Parses a Solana `getTransaction` (`jsonParsed`) RPC result into normalized SOL and
 * SPL token balance changes for the specified `walletAddress`.
 */
export function parseSolanaTransactionForWallet(
  raw: unknown,
  signature: string,
  walletAddress: string,
  commitment: SolanaCommitment = "finalized",
): ParsedSolanaTransaction | null {
  if (!isRecord(raw)) return null;
  const slot = asNumber(raw["slot"]);
  const meta = isRecord(raw["meta"]) ? raw["meta"] : null;
  const tx = isRecord(raw["transaction"]) ? raw["transaction"] : null;
  const message = tx && isRecord(tx["message"]) ? tx["message"] : null;
  const accountKeysRaw = message && Array.isArray(message["accountKeys"]) ? message["accountKeys"] : null;

  if (slot === null || !meta || !accountKeysRaw) {
    return null;
  }

  const accountKeys: string[] = accountKeysRaw
    .map((entry) => {
      if (typeof entry === "string") return entry;
      if (isRecord(entry) && typeof entry["pubkey"] === "string") return entry["pubkey"];
      return "";
    })
    .filter(Boolean);

  const preBalances = Array.isArray(meta["preBalances"]) ? meta["preBalances"] : [];
  const postBalances = Array.isArray(meta["postBalances"]) ? meta["postBalances"] : [];
  const feeLamports = asNumber(meta["fee"]) ?? 0;

  const walletIndex = accountKeys.indexOf(walletAddress);
  let solDelta = 0;
  const isFeePayer = walletIndex === 0;
  if (walletIndex >= 0) {
    const preLamports = asNumber(preBalances[walletIndex]) ?? 0;
    const postLamports = asNumber(postBalances[walletIndex]) ?? 0;
    solDelta = Number(((postLamports - preLamports) / LAMPORTS_PER_SOL).toFixed(9));
  }
  const solDeltaExcludingFee = isFeePayer
    ? Number((solDelta + feeLamports / LAMPORTS_PER_SOL).toFixed(9))
    : solDelta;

  // Aggregate SPL token balances by mint for the tracked wallet owner
  const preMap = new Map<string, { amount: number; decimals: number }>();
  const postMap = new Map<string, { amount: number; decimals: number }>();

  const readTokenBalances = (
    list: unknown,
    target: Map<string, { amount: number; decimals: number }>,
  ) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (!isRecord(entry)) continue;
      const owner = typeof entry["owner"] === "string" ? entry["owner"] : "";
      const mint = typeof entry["mint"] === "string" ? entry["mint"] : "";
      if (!mint || owner !== walletAddress) continue;
      const uiTokenAmount = isRecord(entry["uiTokenAmount"]) ? entry["uiTokenAmount"] : null;
      if (!uiTokenAmount) continue;
      const decimals = asNumber(uiTokenAmount["decimals"]) ?? 0;
      const uiAmount =
        asNumber(uiTokenAmount["uiAmount"]) ??
        asNumber(uiTokenAmount["uiAmountString"]) ??
        (asNumber(uiTokenAmount["amount"]) !== null
          ? (asNumber(uiTokenAmount["amount"]) as number) / Math.pow(10, decimals)
          : null);
      if (uiAmount === null) continue;
      const prev = target.get(mint);
      target.set(mint, {
        amount: (prev?.amount ?? 0) + uiAmount,
        decimals,
      });
    }
  };

  readTokenBalances(meta["preTokenBalances"], preMap);
  readTokenBalances(meta["postTokenBalances"], postMap);

  const allMints = new Set<string>([...preMap.keys(), ...postMap.keys()]);
  const tokenDeltas: SolanaTokenBalanceDelta[] = [];
  for (const mint of allMints) {
    const pre = preMap.get(mint);
    const post = postMap.get(mint);
    const preAmount = pre?.amount ?? 0;
    const postAmount = post?.amount ?? 0;
    const deltaAmount = Number((postAmount - preAmount).toFixed(9));
    if (Math.abs(deltaAmount) > 0) {
      tokenDeltas.push({
        mint,
        owner: walletAddress,
        decimals: post?.decimals ?? pre?.decimals ?? 0,
        preAmount,
        postAmount,
        deltaAmount,
      });
    }
  }

  const blockTime = asNumber(raw["blockTime"]);
  return {
    signature,
    slot,
    blockTime,
    timestampIso: blockTime !== null ? new Date(blockTime * 1000).toISOString() : null,
    finality: commitment,
    succeeded: meta["err"] === null || meta["err"] === undefined,
    feeLamports,
    walletAddress,
    solDelta,
    solDeltaExcludingFee,
    isFeePayer,
    tokenDeltas,
  };
}

export class SolanaRpcAdapter {
  public readonly id = "solana-rpc" as const;
  public readonly monthlyCostEur = 0 as const;

  private readonly endpoint: string;
  private readonly wsEndpoint: string | null;
  private readonly defaultCommitment: SolanaCommitment;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;

  private status: SolanaRpcStatus;
  private rpcIdCounter = 1;

  constructor(config: SolanaRpcAdapterConfig = {}) {
    this.endpoint = (config.endpoint ?? DEFAULT_PUBLIC_SOLANA_RPC_ENDPOINT).trim();
    this.wsEndpoint = config.wsEndpoint ?? null;
    this.defaultCommitment = config.defaultCommitment ?? "finalized";
    this.maxRetries = Math.min(Math.max(config.maxRetries ?? 2, 0), 5);
    this.baseBackoffMs = Math.max(config.baseBackoffMs ?? 250, 10);
    this.maxBackoffMs = Math.max(config.maxBackoffMs ?? 5000, this.baseBackoffMs);
    this.fetchFn = config.fetchFn ?? fetch;
    this.sleepFn =
      config.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nowFn = config.nowFn ?? (() => Date.now());

    const isPublicDev =
      this.endpoint.includes("api.mainnet-beta.solana.com") ||
      this.endpoint === "/api/solana/rpc";

    this.status = {
      id: "solana-rpc",
      endpoint: this.endpoint,
      isPublicDevEndpoint: isPublicDev,
      availability: "unverified",
      lastSuccessfulSyncAt: null,
      lastLatencyMs: null,
      lastError: null,
      websocketSupported: Boolean(this.wsEndpoint && typeof WebSocket !== "undefined"),
      monthlyCostEur: 0,
    };
  }

  public getStatus(): SolanaRpcStatus {
    return { ...this.status };
  }

  public async rpcCall<T>(
    method: string,
    params: unknown[],
    validator: (raw: unknown) => T | null,
  ): Promise<SolanaRpcResult<T>> {
    if (!READONLY_METHODS.has(method)) {
      return {
        ok: false,
        error: {
          code: "FORBIDDEN_METHOD",
          message: `SECURITY BLOCK: Solana RPC method '${method}' is forbidden (READ-ONLY PAPER MODE).`,
        },
      };
    }

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const startedAt = this.nowFn();
      try {
        const res = await this.fetchFn(this.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: this.rpcIdCounter++,
            method,
            params,
          }),
        });

        const latencyMs = Math.max(1, this.nowFn() - startedAt);

        if (res.status === 429) {
          const backoffMs = this.baseBackoffMs * Math.pow(2, attempt);
          const retryAfterMs = parseRetryAfterHeader(
            res.headers.get("Retry-After"),
            backoffMs,
            this.maxBackoffMs,
          );
          if (attempt < this.maxRetries) {
            await this.sleepFn(retryAfterMs);
            continue;
          }
          const message = "Solana RPC rate limit exceeded (HTTP 429).";
          this.status = {
            ...this.status,
            availability: "rate_limited",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return {
            ok: false,
            latencyMs,
            error: { code: "RATE_LIMITED", httpStatus: 429, message, retryAfterMs },
          };
        }

        if (res.status >= 500) {
          const backoffMs = Math.min(this.baseBackoffMs * Math.pow(2, attempt), this.maxBackoffMs);
          if (attempt < this.maxRetries) {
            await this.sleepFn(backoffMs);
            continue;
          }
          const message = `Solana RPC server error (HTTP ${res.status}).`;
          this.status = {
            ...this.status,
            availability: "unavailable",
            lastLatencyMs: latencyMs,
            lastError: message,
          };
          return { ok: false, latencyMs, error: { code: "RPC_ERROR", httpStatus: res.status, message } };
        }

        const payload: unknown = await res.json();
        if (!isRecord(payload)) {
          const message = `Solana RPC returned non-object JSON for ${method}.`;
          this.status = { ...this.status, availability: "degraded", lastError: message };
          return { ok: false, latencyMs, error: { code: "INVALID_SCHEMA", message } };
        }

        if (isRecord(payload["error"])) {
          const rpcCode = asNumber(payload["error"]["code"]) ?? undefined;
          const rpcMsg =
            typeof payload["error"]["message"] === "string"
              ? payload["error"]["message"]
              : "Solana RPC error";
          if (rpcCode === -32005 || rpcMsg.toLowerCase().includes("rate limit")) {
            const backoffMs = Math.min(
              this.baseBackoffMs * Math.pow(2, attempt),
              this.maxBackoffMs,
            );
            if (attempt < this.maxRetries) {
              await this.sleepFn(backoffMs);
              continue;
            }
            this.status = { ...this.status, availability: "rate_limited", lastError: rpcMsg };
            return {
              ok: false,
              latencyMs,
              error: { code: "RATE_LIMITED", rpcCode, message: rpcMsg, retryAfterMs: backoffMs },
            };
          }
          this.status = { ...this.status, availability: "degraded", lastError: rpcMsg };
          return { ok: false, latencyMs, error: { code: "RPC_ERROR", rpcCode, message: rpcMsg } };
        }

        const validated = validator(payload["result"]);
        if (validated === null) {
          const message = `Solana RPC returned invalid schema for ${method}.`;
          this.status = { ...this.status, availability: "degraded", lastError: message };
          return { ok: false, latencyMs, error: { code: "INVALID_SCHEMA", message } };
        }

        this.status = {
          ...this.status,
          availability: "available",
          lastSuccessfulSyncAt: new Date(this.nowFn()).toISOString(),
          lastLatencyMs: latencyMs,
          lastError: null,
        };
        return { ok: true, data: validated, latencyMs };
      } catch (err) {
        const backoffMs = Math.min(this.baseBackoffMs * Math.pow(2, attempt), this.maxBackoffMs);
        if (attempt < this.maxRetries) {
          await this.sleepFn(backoffMs);
          continue;
        }
        const message =
          err instanceof Error ? `Network error: ${err.message}` : "Network error reaching Solana RPC.";
        this.status = { ...this.status, availability: "unavailable", lastError: message };
        return { ok: false, error: { code: "NETWORK_ERROR", message } };
      }
    }

    return { ok: false, error: { code: "NETWORK_ERROR", message: "Retry budget exhausted." } };
  }

  public async checkHealth(): Promise<SolanaRpcResult<{ slot: number }>> {
    return this.rpcCall(
      "getSlot",
      [{ commitment: this.defaultCommitment }],
      (raw) => {
        const slot = asNumber(raw);
        return slot !== null ? { slot } : null;
      },
    );
  }

  public async getSignaturesForAddress(
    walletAddress: string,
    options: {
      limit?: number;
      before?: string;
      until?: string;
      commitment?: SolanaCommitment;
    } = {},
  ): Promise<SolanaRpcResult<SolanaSignatureInfo[]>> {
    const cfg: Record<string, unknown> = {
      limit: Math.min(Math.max(1, Math.floor(options.limit ?? 20)), 100),
      commitment: options.commitment ?? this.defaultCommitment,
    };
    if (options.before) cfg["before"] = options.before;
    if (options.until) cfg["until"] = options.until;

    return this.rpcCall(
      "getSignaturesForAddress",
      [walletAddress, cfg],
      validateSignaturesResponse,
    );
  }

  public async getParsedTransactionForWallet(
    signature: string,
    walletAddress: string,
    commitment: SolanaCommitment = this.defaultCommitment,
  ): Promise<SolanaRpcResult<ParsedSolanaTransaction>> {
    const res = await this.rpcCall(
      "getTransaction",
      [
        signature,
        {
          encoding: "jsonParsed",
          commitment,
          maxSupportedTransactionVersion: 0,
        },
      ],
      (raw) => {
        if (raw === null) return "NOT_FOUND" as const;
        return parseSolanaTransactionForWallet(raw, signature, walletAddress, commitment);
      },
    );

    if (!res.ok) {
      return { ok: false, latencyMs: res.latencyMs, error: res.error };
    }
    if (res.data === "NOT_FOUND" || !res.data) {
      return {
        ok: false,
        latencyMs: res.latencyMs,
        error: { code: "NOT_FOUND", message: `Transaction ${signature} not found at ${commitment}.` },
      };
    }
    return { ok: true, data: res.data, latencyMs: res.latencyMs };
  }

  /**
   * Optional WebSocket log subscription when running in a runtime with persistent WebSockets
   * and a configured `wsEndpoint`. Returns an unsubscribe callback, or null when unsupported.
   */
  public subscribeWalletLogs(
    walletAddress: string,
    onSignature: (signature: string, slot: number | null) => void,
    onError?: (reason: string) => void,
  ): (() => void) | null {
    if (!this.wsEndpoint || typeof WebSocket === "undefined") {
      onError?.("WebSocket subscriptions are not available in this runtime (using HTTP polling).");
      return null;
    }
    const ws = new WebSocket(this.wsEndpoint);
    ws.addEventListener("open", () => {
      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: this.rpcIdCounter++,
          method: "logsSubscribe",
          params: [{ mentions: [walletAddress] }, { commitment: this.defaultCommitment }],
        }),
      );
    });
    ws.addEventListener("message", (evt) => {
      try {
        const parsed: unknown = JSON.parse(String(evt.data));
        if (!isRecord(parsed) || !isRecord(parsed["params"])) return;
        const result = isRecord(parsed["params"]["result"]) ? parsed["params"]["result"] : null;
        const value = result && isRecord(result["value"]) ? result["value"] : null;
        const ctx = result && isRecord(result["context"]) ? result["context"] : null;
        const sig = value && typeof value["signature"] === "string" ? value["signature"] : null;
        if (sig) {
          onSignature(sig, ctx ? asNumber(ctx["slot"]) : null);
        }
      } catch {
        // Ignore malformed WS frames
      }
    });
    ws.addEventListener("error", () => {
      onError?.("Solana RPC WebSocket connection error.");
    });
    return () => {
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
    };
  }
}
