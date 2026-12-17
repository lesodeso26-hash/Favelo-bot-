/**
 * Trader Activity Engine, Historical Backfill & Cross-Source Validation (Phase 3).
 *
 * Strictly READ-ONLY intelligence pipeline:
 * - Classifies finalized Solana transactions conservatively into BUY, SELL, PARTIAL_SELL,
 *   or UNKNOWN (never misclassifying arbitrary transfers/airdrops as trades).
 * - Reconciles Pump.fun + Solana RPC observations by `txSignature`, preferring verified
 *   on-chain balance changes and recording discrepancies.
 * - Uses persistent per-wallet cursors (`lastSignature` for incremental sync,
 *   `backfillCursor` for paginated historical backfill) to prevent duplicate ingestion
 *   and avoid re-downloading full histories.
 */

import type { PumpFunWalletTrade } from "../adapters/pumpfun";
import type {
  ParsedSolanaTransaction,
  SolanaCommitment,
  SolanaRpcAdapter,
} from "../adapters/solana-rpc";
import type { FaveloDatabaseRepository } from "../database";

export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const MIN_SOL_EVIDENCE = 0.0001;

export type NormalizedEventClassification = "BUY" | "SELL" | "PARTIAL_SELL" | "UNKNOWN";

export interface NormalizedTraderActivityEvent {
  txSignature: string;
  traderId: string;
  walletAddress: string;
  slot: number;
  blockTimestamp: string | null;
  detectedAt: string;
  detectionDelayMs: number | null;
  classification: NormalizedEventClassification;
  confidence: number;
  classificationReason: string;
  finality: SolanaCommitment;
  tokenMint: string | null;
  tokenSymbol: string | null;
  solAmount: number | null;
  tokenAmount: number | null;
  partialSellPct: number | null;
  sources: Array<"solana-rpc" | "pumpfun">;
  primarySource: "solana-rpc" | "pumpfun";
  discrepancies: string[];
  providerMetadata: Record<string, unknown>;
}

export interface WalletSyncCheckpoint {
  walletAddress: string;
  traderId: string;
  /** Most recent confirmed signature synced (used as `until` for incremental polling). */
  lastSignature: string | null;
  /** Oldest signature reached during historical backfill (used as `before` cursor). */
  backfillCursor: string | null;
  backfillCompleted: boolean;
  lastSlot: number | null;
  lastSyncedAt: string | null;
  totalEventsIngested: number;
  consecutiveFailures: number;
  lastError: string | null;
}

export interface ActivitySyncTelemetry {
  monitoredTradersCount: number;
  successfulSyncs: number;
  failedSyncs: number;
  lastSuccessfulSyncAt: string | null;
  lastError: string | null;
  avgDetectionDelayMs: number | null;
  duplicateSignaturesSkipped: number;
  eventsIngested: number;
}

export interface BackfillOptions {
  /** Max pages to fetch per backfill run (bounded to protect €0 rate limits). */
  maxPages?: number;
  pageSize?: number;
  commitment?: SolanaCommitment;
  delayBetweenRequestsMs?: number;
}

export interface SyncWalletResult {
  ok: boolean;
  walletAddress: string;
  newEvents: NormalizedTraderActivityEvent[];
  duplicatesSkipped: number;
  pagesFetched: number;
  checkpoint: WalletSyncCheckpoint;
  error?: string;
}

/**
 * Conservatively classifies a parsed Solana transaction using verified on-chain
 * SOL/WSOL and SPL token balance deltas. Returns UNKNOWN whenever evidence is insufficient.
 */
export function classifySolanaTransaction(
  tx: ParsedSolanaTransaction,
  traderId: string,
  detectedAtIso: string = new Date().toISOString(),
): NormalizedTraderActivityEvent {
  const detectionDelayMs =
    tx.blockTime !== null
      ? Math.max(0, Date.parse(detectedAtIso) - tx.blockTime * 1000)
      : null;

  const baseEvent: Omit<
    NormalizedTraderActivityEvent,
    "classification" | "confidence" | "classificationReason" | "tokenMint" | "solAmount" | "tokenAmount" | "partialSellPct"
  > = {
    txSignature: tx.signature,
    traderId,
    walletAddress: tx.walletAddress,
    slot: tx.slot,
    blockTimestamp: tx.timestampIso,
    detectedAt: detectedAtIso,
    detectionDelayMs,
    finality: tx.finality,
    tokenSymbol: null,
    sources: ["solana-rpc"],
    primarySource: "solana-rpc",
    discrepancies: [],
    providerMetadata: {
      feeLamports: tx.feeLamports,
      isFeePayer: tx.isFeePayer,
      succeeded: tx.succeeded,
      tokenDeltaCount: tx.tokenDeltas.length,
    },
  };

  if (!tx.succeeded) {
    return {
      ...baseEvent,
      classification: "UNKNOWN",
      confidence: 0,
      classificationReason: "Transaction failed on-chain (meta.err != null).",
      tokenMint: null,
      solAmount: null,
      tokenAmount: null,
      partialSellPct: null,
    };
  }

  // Combine native SOL delta (excluding tx fee) with any Wrapped SOL (WSOL) delta
  const wsolDelta = tx.tokenDeltas
    .filter((d) => d.mint === WRAPPED_SOL_MINT)
    .reduce((sum, d) => sum + d.deltaAmount, 0);
  const effectiveSolDelta = Number((tx.solDeltaExcludingFee + wsolDelta).toFixed(9));

  const nonSolDeltas = tx.tokenDeltas.filter((d) => d.mint !== WRAPPED_SOL_MINT);

  if (nonSolDeltas.length === 0) {
    return {
      ...baseEvent,
      classification: "UNKNOWN",
      confidence: 0.1,
      classificationReason:
        "No non-SOL SPL token balance change detected (likely pure SOL transfer or system instruction).",
      tokenMint: null,
      solAmount: Math.abs(effectiveSolDelta) > 0 ? Math.abs(effectiveSolDelta) : null,
      tokenAmount: null,
      partialSellPct: null,
    };
  }

  if (nonSolDeltas.length > 1) {
    return {
      ...baseEvent,
      classification: "UNKNOWN",
      confidence: 0.2,
      classificationReason:
        "Multiple non-SOL SPL token balances changed in one transaction (ambiguous swap/LP/batch).",
      tokenMint: null,
      solAmount: Math.abs(effectiveSolDelta) > 0 ? Math.abs(effectiveSolDelta) : null,
      tokenAmount: null,
      partialSellPct: null,
    };
  }

  const token = nonSolDeltas[0]!;
  const finalityConfidence = tx.finality === "finalized" ? 0.95 : 0.65;

  // BUY: wallet received tokens AND spent SOL/WSOL
  if (token.deltaAmount > 0 && effectiveSolDelta < -MIN_SOL_EVIDENCE) {
    return {
      ...baseEvent,
      classification: "BUY",
      confidence: finalityConfidence,
      classificationReason:
        tx.finality === "finalized"
          ? "Finalized on-chain evidence: SOL decreased and single SPL token balance increased."
          : `Provisional (${tx.finality}) on-chain evidence: SOL decreased and SPL token increased.`,
      tokenMint: token.mint,
      solAmount: Number(Math.abs(effectiveSolDelta).toFixed(6)),
      tokenAmount: Number(token.deltaAmount.toFixed(6)),
      partialSellPct: null,
    };
  }

  // SELL / PARTIAL_SELL: wallet sent tokens AND received SOL/WSOL
  if (token.deltaAmount < 0 && effectiveSolDelta > MIN_SOL_EVIDENCE) {
    const soldAmount = Math.abs(token.deltaAmount);
    const isPartial = token.preAmount > 0 && token.postAmount > 0;
    const partialSellPct =
      token.preAmount > 0
        ? Math.min(100, Math.max(0, Number(((soldAmount / token.preAmount) * 100).toFixed(2))))
        : null;

    return {
      ...baseEvent,
      classification: isPartial ? "PARTIAL_SELL" : "SELL",
      confidence: finalityConfidence,
      classificationReason: isPartial
        ? `On-chain partial sale detected (${partialSellPct ?? "?"}% of pre-tx token balance sold for SOL).`
        : "On-chain full sale detected (token balance reduced to 0 and SOL increased).",
      tokenMint: token.mint,
      solAmount: Number(effectiveSolDelta.toFixed(6)),
      tokenAmount: Number(soldAmount.toFixed(6)),
      partialSellPct,
    };
  }

  // Token moved without opposite SOL flow (airdrop, wallet transfer, burn, etc.)
  return {
    ...baseEvent,
    classification: "UNKNOWN",
    confidence: 0.15,
    classificationReason:
      "SPL token balance changed without corresponding opposite SOL flow (transfer/airdrop/non-SOL swap).",
    tokenMint: token.mint,
    solAmount: Math.abs(effectiveSolDelta) > 0 ? Number(Math.abs(effectiveSolDelta).toFixed(6)) : null,
    tokenAmount: Number(Math.abs(token.deltaAmount).toFixed(6)),
    partialSellPct: null,
  };
}

/**
 * Reconciles an on-chain Solana RPC event with a Pump.fun trade record sharing the
 * same transaction signature. Always prefers verified on-chain balance changes and
 * records discrepancies transparently.
 */
export function reconcileTransactionSources(
  onChain: NormalizedTraderActivityEvent | null,
  pumpFunTrade: PumpFunWalletTrade | null,
  traderId: string,
  walletAddress: string,
  detectedAtIso: string = new Date().toISOString(),
): NormalizedTraderActivityEvent | null {
  if (!onChain && !pumpFunTrade) return null;

  if (onChain && !pumpFunTrade) {
    return onChain;
  }

  if (!onChain && pumpFunTrade) {
    const blockMs = Date.parse(pumpFunTrade.timestamp);
    const detectionDelayMs = !Number.isNaN(blockMs)
      ? Math.max(0, Date.parse(detectedAtIso) - blockMs)
      : null;

    return {
      txSignature: pumpFunTrade.txSignature,
      traderId,
      walletAddress,
      slot: pumpFunTrade.slot,
      blockTimestamp: pumpFunTrade.timestamp,
      detectedAt: detectedAtIso,
      detectionDelayMs,
      classification: pumpFunTrade.side,
      confidence: 0.75,
      classificationReason:
        "Reported by Pump.fun Developer API (awaiting on-chain Solana RPC verification).",
      finality: "confirmed",
      tokenMint: pumpFunTrade.mint,
      tokenSymbol: pumpFunTrade.symbol,
      solAmount: pumpFunTrade.solAmount,
      tokenAmount: pumpFunTrade.tokenAmount,
      partialSellPct: null,
      sources: ["pumpfun"],
      primarySource: "pumpfun",
      discrepancies: [],
      providerMetadata: { pumpfun: pumpFunTrade },
    };
  }

  // Both sources present for the same signature: prefer verified on-chain deltas
  const rpcEvent = onChain!;
  const pf = pumpFunTrade!;
  const discrepancies: string[] = [...rpcEvent.discrepancies];

  const rpcSide =
    rpcEvent.classification === "PARTIAL_SELL" ? "SELL" : rpcEvent.classification;
  if (rpcSide !== "UNKNOWN" && rpcSide !== pf.side) {
    discrepancies.push(
      `Side mismatch: on-chain=${rpcEvent.classification} vs pumpfun=${pf.side} (kept on-chain).`,
    );
  }
  if (rpcEvent.tokenMint && rpcEvent.tokenMint !== pf.mint) {
    discrepancies.push(
      `Mint mismatch: on-chain=${rpcEvent.tokenMint} vs pumpfun=${pf.mint} (kept on-chain).`,
    );
  }
  if (
    rpcEvent.solAmount !== null &&
    pf.solAmount > 0 &&
    Math.abs(rpcEvent.solAmount - pf.solAmount) / pf.solAmount > 0.05
  ) {
    discrepancies.push(
      `SOL amount variance >5%: on-chain=${rpcEvent.solAmount} vs pumpfun=${pf.solAmount} (kept on-chain).`,
    );
  }

  return {
    ...rpcEvent,
    tokenSymbol: rpcEvent.tokenSymbol ?? pf.symbol,
    sources: ["solana-rpc", "pumpfun"],
    primarySource: "solana-rpc",
    discrepancies,
    providerMetadata: {
      ...rpcEvent.providerMetadata,
      pumpfunMatched: true,
      pumpfunSide: pf.side,
      pumpfunSolAmount: pf.solAmount,
    },
  };
}

export class TraderActivityEngine {
  private readonly rpc: SolanaRpcAdapter;
  private readonly checkpoints = new Map<string, WalletSyncCheckpoint>();
  /** Wallet-scoped keys (`walletAddress:txSignature`) matching DB UNIQUE (owner_id, trader_wallet_id, tx_signature). */
  private readonly seenWalletSignatures = new Set<string>();
  /** Legacy bare signatures passed via `knownSignatures` without wallet prefix. */
  private readonly legacyKnownSignatures = new Set<string>();
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;

  private telemetry: ActivitySyncTelemetry = {
    monitoredTradersCount: 0,
    successfulSyncs: 0,
    failedSyncs: 0,
    lastSuccessfulSyncAt: null,
    lastError: null,
    avgDetectionDelayMs: null,
    duplicateSignaturesSkipped: 0,
    eventsIngested: 0,
  };
  private detectionDelaySamples: number[] = [];

  constructor(
    rpc: SolanaRpcAdapter,
    options: {
      initialCheckpoints?: WalletSyncCheckpoint[];
      knownSignatures?: string[];
      sleepFn?: (ms: number) => Promise<void>;
      nowFn?: () => number;
    } = {},
  ) {
    this.rpc = rpc;
    this.sleepFn =
      options.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nowFn = options.nowFn ?? (() => Date.now());

    for (const cp of options.initialCheckpoints ?? []) {
      this.checkpoints.set(cp.walletAddress, { ...cp });
    }
    for (const sig of options.knownSignatures ?? []) {
      if (sig.includes(":")) {
        this.seenWalletSignatures.add(sig);
      } else {
        this.legacyKnownSignatures.add(sig);
      }
    }
    this.telemetry.monitoredTradersCount = this.checkpoints.size;
  }

  private hasSeenForWallet(walletAddress: string, signature: string): boolean {
    return (
      this.seenWalletSignatures.has(`${walletAddress}:${signature}`) ||
      this.legacyKnownSignatures.has(signature)
    );
  }

  private markSeenForWallet(walletAddress: string, signature: string): void {
    this.seenWalletSignatures.add(`${walletAddress}:${signature}`);
  }

  public getCheckpoint(walletAddress: string, traderId: string): WalletSyncCheckpoint {
    const existing = this.checkpoints.get(walletAddress);
    if (existing) return { ...existing };
    const created: WalletSyncCheckpoint = {
      walletAddress,
      traderId,
      lastSignature: null,
      backfillCursor: null,
      backfillCompleted: false,
      lastSlot: null,
      lastSyncedAt: null,
      totalEventsIngested: 0,
      consecutiveFailures: 0,
      lastError: null,
    };
    this.checkpoints.set(walletAddress, created);
    this.telemetry.monitoredTradersCount = this.checkpoints.size;
    return { ...created };
  }

  public getTelemetry(): ActivitySyncTelemetry {
    return { ...this.telemetry };
  }

  public listCheckpoints(): WalletSyncCheckpoint[] {
    return Array.from(this.checkpoints.values()).map((cp) => ({ ...cp }));
  }

  /**
   * Incremental synchronization for a single tracked wallet using its persistent
   * `lastSignature` (`until`) so already-processed history is never re-downloaded.
   */
  public async syncWalletIncremental(
    walletAddress: string,
    traderId: string,
    options: {
      limit?: number;
      commitment?: SolanaCommitment;
      pumpFunTrades?: PumpFunWalletTrade[];
    } = {},
  ): Promise<SyncWalletResult> {
    const cp = this.getCheckpoint(walletAddress, traderId);
    const commitment = options.commitment ?? "finalized";
    const limit = Math.min(Math.max(1, options.limit ?? 15), 50);

    const sigRes = await this.rpc.getSignaturesForAddress(walletAddress, {
      limit,
      until: cp.lastSignature ?? undefined,
      commitment,
    });

    if (!sigRes.ok || !sigRes.data) {
      const error = sigRes.error?.message ?? "Failed to fetch wallet signatures.";
      const updated: WalletSyncCheckpoint = {
        ...cp,
        consecutiveFailures: cp.consecutiveFailures + 1,
        lastError: error,
      };
      this.checkpoints.set(walletAddress, updated);
      this.telemetry.failedSyncs += 1;
      this.telemetry.lastError = error;
      return {
        ok: false,
        walletAddress,
        newEvents: [],
        duplicatesSkipped: 0,
        pagesFetched: 1,
        checkpoint: updated,
        error,
      };
    }

    const pfBySig = new Map<string, PumpFunWalletTrade>();
    for (const trade of options.pumpFunTrades ?? []) {
      pfBySig.set(trade.txSignature, trade);
    }

    const newEvents: NormalizedTraderActivityEvent[] = [];
    let duplicatesSkipped = 0;

    for (const sigInfo of sigRes.data) {
      if (this.hasSeenForWallet(walletAddress, sigInfo.signature)) {
        duplicatesSkipped += 1;
        continue;
      }

      const txRes = await this.rpc.getParsedTransactionForWallet(
        sigInfo.signature,
        walletAddress,
        commitment,
      );
      if (!txRes.ok || !txRes.data) {
        continue;
      }

      const detectedAtIso = new Date(this.nowFn()).toISOString();
      const classified = classifySolanaTransaction(txRes.data, traderId, detectedAtIso);
      const reconciled =
        reconcileTransactionSources(
          classified,
          pfBySig.get(sigInfo.signature) ?? null,
          traderId,
          walletAddress,
          detectedAtIso,
        ) ?? classified;

      this.markSeenForWallet(walletAddress, sigInfo.signature);
      newEvents.push(reconciled);

      if (reconciled.detectionDelayMs !== null) {
        this.detectionDelaySamples.push(reconciled.detectionDelayMs);
        if (this.detectionDelaySamples.length > 50) {
          this.detectionDelaySamples.shift();
        }
      }
    }

    const newestSig = sigRes.data[0]?.signature ?? cp.lastSignature;
    const oldestSig = sigRes.data[sigRes.data.length - 1]?.signature ?? cp.backfillCursor;
    const highestSlot = sigRes.data[0]?.slot ?? cp.lastSlot;
    const syncedAt = new Date(this.nowFn()).toISOString();

    const updated: WalletSyncCheckpoint = {
      ...cp,
      lastSignature: newestSig,
      backfillCursor: cp.backfillCursor ?? oldestSig,
      lastSlot: highestSlot,
      lastSyncedAt: syncedAt,
      totalEventsIngested: cp.totalEventsIngested + newEvents.length,
      consecutiveFailures: 0,
      lastError: null,
    };
    this.checkpoints.set(walletAddress, updated);

    this.telemetry.successfulSyncs += 1;
    this.telemetry.lastSuccessfulSyncAt = syncedAt;
    this.telemetry.lastError = null;
    this.telemetry.duplicateSignaturesSkipped += duplicatesSkipped;
    this.telemetry.eventsIngested += newEvents.length;
    if (this.detectionDelaySamples.length > 0) {
      const sum = this.detectionDelaySamples.reduce((a, b) => a + b, 0);
      this.telemetry.avgDetectionDelayMs = Math.round(sum / this.detectionDelaySamples.length);
    }

    return {
      ok: true,
      walletAddress,
      newEvents,
      duplicatesSkipped,
      pagesFetched: 1,
      checkpoint: updated,
    };
  }

  /**
   * Controlled paginated historical backfill using `before: checkpoint.backfillCursor`.
   * Stops automatically when `backfillCompleted` is true, an empty/short page is returned,
   * or `maxPages` is reached.
   */
  public async backfillWalletHistory(
    walletAddress: string,
    traderId: string,
    options: BackfillOptions = {},
  ): Promise<SyncWalletResult> {
    let cp = this.getCheckpoint(walletAddress, traderId);
    if (cp.backfillCompleted) {
      return {
        ok: true,
        walletAddress,
        newEvents: [],
        duplicatesSkipped: 0,
        pagesFetched: 0,
        checkpoint: cp,
      };
    }

    const maxPages = Math.min(Math.max(1, options.maxPages ?? 3), 10);
    const pageSize = Math.min(Math.max(1, options.pageSize ?? 20), 50);
    const commitment = options.commitment ?? "finalized";
    const delayMs = Math.max(0, options.delayBetweenRequestsMs ?? 150);

    const allEvents: NormalizedTraderActivityEvent[] = [];
    let totalDuplicates = 0;
    let pagesFetched = 0;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0 && delayMs > 0) {
        await this.sleepFn(delayMs);
      }

      const sigRes = await this.rpc.getSignaturesForAddress(walletAddress, {
        limit: pageSize,
        before: cp.backfillCursor ?? undefined,
        commitment,
      });
      pagesFetched += 1;

      if (!sigRes.ok || !sigRes.data) {
        const error = sigRes.error?.message ?? "Historical backfill RPC error.";
        cp = {
          ...cp,
          consecutiveFailures: cp.consecutiveFailures + 1,
          lastError: error,
        };
        this.checkpoints.set(walletAddress, cp);
        this.telemetry.failedSyncs += 1;
        this.telemetry.lastError = error;
        return {
          ok: false,
          walletAddress,
          newEvents: allEvents,
          duplicatesSkipped: totalDuplicates,
          pagesFetched,
          checkpoint: cp,
          error,
        };
      }

      if (sigRes.data.length === 0) {
        cp = {
          ...cp,
          backfillCompleted: true,
          lastSyncedAt: new Date(this.nowFn()).toISOString(),
          consecutiveFailures: 0,
          lastError: null,
        };
        this.checkpoints.set(walletAddress, cp);
        break;
      }

      for (const sigInfo of sigRes.data) {
        if (this.hasSeenForWallet(walletAddress, sigInfo.signature)) {
          totalDuplicates += 1;
          continue;
        }
        const txRes = await this.rpc.getParsedTransactionForWallet(
          sigInfo.signature,
          walletAddress,
          commitment,
        );
        if (!txRes.ok || !txRes.data) continue;

        const detectedAtIso = new Date(this.nowFn()).toISOString();
        const classified = classifySolanaTransaction(txRes.data, traderId, detectedAtIso);
        this.markSeenForWallet(walletAddress, sigInfo.signature);
        allEvents.push(classified);
      }

      const oldestSig = sigRes.data[sigRes.data.length - 1]!.signature;
      const newestSig = cp.lastSignature ?? sigRes.data[0]!.signature;
      const reachedEnd = sigRes.data.length < pageSize;

      cp = {
        ...cp,
        lastSignature: newestSig,
        backfillCursor: oldestSig,
        backfillCompleted: reachedEnd,
        lastSlot: cp.lastSlot ?? sigRes.data[0]!.slot,
        lastSyncedAt: new Date(this.nowFn()).toISOString(),
        totalEventsIngested: cp.totalEventsIngested + allEvents.length,
        consecutiveFailures: 0,
        lastError: null,
      };
      this.checkpoints.set(walletAddress, cp);

      if (reachedEnd) break;
    }

    this.telemetry.successfulSyncs += 1;
    this.telemetry.lastSuccessfulSyncAt = cp.lastSyncedAt;
    this.telemetry.duplicateSignaturesSkipped += totalDuplicates;
    this.telemetry.eventsIngested += allEvents.length;

    return {
      ok: true,
      walletAddress,
      newEvents: allEvents,
      duplicatesSkipped: totalDuplicates,
      pagesFetched,
      checkpoint: cp,
    };
  }
}

export interface PersistActivityEventsSummary {
  persisted: number;
  duplicatesSkipped: number;
  skippedUnclassified: number;
  errors: string[];
}

/**
 * Persists verified normalized trader activity events (`BUY`, `SELL`, `PARTIAL_SELL`
 * with a non-null `tokenMint` and `txSignature`) into Supabase via `FaveloDatabaseRepository`.
 * Preserves `txSignature` and `walletAddress`, supports multi-wallet same-tx events via
 * wallet-scoped idempotency keys & `(owner_id, trader_wallet_id, tx_signature)` uniqueness,
 * and skips `UNKNOWN` or incomplete events without fabricating data.
 */
export async function persistVerifiedActivityEvents(
  repository: Pick<FaveloDatabaseRepository, "recordTraderEvent">,
  events: NormalizedTraderActivityEvent[],
  walletIdByAddress: Map<string, string>,
): Promise<PersistActivityEventsSummary> {
  let persisted = 0;
  let duplicatesSkipped = 0;
  let skippedUnclassified = 0;
  const errors: string[] = [];

  for (const ev of events) {
    if (ev.classification === "UNKNOWN" || !ev.tokenMint || !ev.txSignature) {
      skippedUnclassified += 1;
      continue;
    }
    const traderWalletId = walletIdByAddress.get(ev.walletAddress);
    if (!traderWalletId) {
      skippedUnclassified += 1;
      continue;
    }

    const side: "BUY" | "SELL" = ev.classification === "BUY" ? "BUY" : "SELL";
    const res = await repository.recordTraderEvent({
      traderWalletId,
      sourceAdapter: ev.primarySource,
      txSignature: ev.txSignature,
      slot: ev.slot,
      tokenMint: ev.tokenMint,
      tokenSymbol: ev.tokenSymbol ?? undefined,
      side,
      amountSol: ev.solAmount ?? 0,
      tokenAmount: ev.tokenAmount,
      classification: ev.classification,
      confidence: ev.confidence,
      finality: ev.finality,
      partialSellPct: ev.partialSellPct,
      discrepancies: ev.discrepancies,
      providerMetadata: {
        ...ev.providerMetadata,
        walletAddress: ev.walletAddress,
        sources: ev.sources,
      },
      detectedAt: ev.detectedAt,
    });

    if (!res.ok) {
      errors.push(res.error.message);
    } else if (res.duplicate) {
      duplicatesSkipped += 1;
    } else {
      persisted += 1;
    }
  }

  return { persisted, duplicatesSkipped, skippedUnclassified, errors };
}
