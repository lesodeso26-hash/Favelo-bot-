import type { SupabaseClient } from "@supabase/supabase-js";
import { assertPaperTradingOnly } from "../../config/runtime";
import type { RiskSettingsState } from "../../types/domain";
import { validateTrackedWalletAddress } from "../wallet-tracking";
import type {
  AllocationRecommendationRow,
  BotNotificationRow,
  BotOrderRow,
  BotPositionRow,
  CopySignalRow,
  DbError,
  DbResult,
  ExecutionLogRow,
  PerformanceChangeAlertRow,
  PersistedDashboardSnapshot,
  Phase5SchemaVerificationReport,
  PipelineEventTraceRow,
  ProviderHealthHistoryRow,
  ReconciliationReportRow,
  RiskSettingsRow,
  StrategyEvaluationRunRow,
  SyncCoverageSnapshotRow,
  SystemIncidentRow,
  SystemSettingsRow,
  TrackedTraderRow,
  TraderCopySettingsRow,
  TraderEventRow,
  TraderPerformanceRow,
  TraderScoreRow,
  TraderScoringConfigRow,
  TraderScoringHistoryRow,
  TraderWalletRow,
  WalletBalanceRow,
  WalletSyncCheckpointRow,
  WorkerHeartbeatRow,
} from "./types";

interface PostgrestLikeError {
  code?: string;
  message?: string;
}

export function classifyDbError(err: unknown): DbError {
  if (err && typeof err === "object") {
    const pg = err as PostgrestLikeError;
    const code = pg.code ?? "";
    const message = pg.message ?? "Database operation failed.";

    if (code === "23505") {
      return { code: "DUPLICATE", message, rawCode: code };
    }
    if (code === "42501" || message.toLowerCase().includes("row-level security")) {
      return {
        code: "RLS_DENIED",
        message: "Access denied by Row Level Security policy. Check authentication and owner scope.",
        rawCode: code,
      };
    }
    if (
      code.startsWith("08") ||
      code === "57P01" ||
      message.toLowerCase().includes("fetch") ||
      message.toLowerCase().includes("network") ||
      message.toLowerCase().includes("timeout")
    ) {
      return {
        code: "OUTAGE",
        message: `Database temporarily unavailable: ${message}`,
        rawCode: code,
      };
    }
    return { code: "UNKNOWN", message, rawCode: code };
  }

  return {
    code: "OUTAGE",
    message: err instanceof Error ? err.message : "Unexpected database error.",
  };
}

export function validateRiskSettings(settings: RiskSettingsState): string | null {
  if (settings.riskPerTradePct <= 0 || settings.riskPerTradePct > 25) {
    return "Risk per trade must be between 0.5% and 25%.";
  }
  if (settings.maxPositionSizePct <= 0 || settings.maxPositionSizePct > 50) {
    return "Max position size must be between 1% and 50%.";
  }
  if (settings.stopLossPct >= 0 || settings.stopLossPct < -90) {
    return "Stop-loss must be negative and above -90%.";
  }
  if (settings.takeProfitPct <= 0) {
    return "Take-profit must be greater than 0%.";
  }
  if (settings.dailyLossLimitPct >= 0 || settings.dailyLossLimitPct < -90) {
    return "Daily loss limit must be negative and above -90%.";
  }
  if (settings.maxOpenPositions < 1 || settings.maxOpenPositions > 50) {
    return "Max open positions must be between 1 and 50.";
  }
  return null;
}

export function mapRiskRowToState(row: RiskSettingsRow): RiskSettingsState {
  return {
    riskPerTradePct: Number(row.risk_per_trade_pct),
    maxPositionSizePct: Number(row.max_position_size_pct),
    stopLossPct: Number(row.stop_loss_pct),
    takeProfitPct: Number(row.take_profit_pct),
    dailyLossLimitPct: Number(row.daily_loss_limit_pct),
    maxOpenPositions: Number(row.max_open_positions),
    maxPositionsCap: 50,
    riskMode: row.risk_mode,
    verifiedTokensOnly: Boolean(row.verified_tokens_only),
    antiScamFilter: Boolean(row.anti_scam_filter),
  };
}

/**
 * Typed, RLS-aware repository for all 11 Favelo Bot tables.
 * Enforces PAPER TRADING ONLY on every write operation.
 */
/**
 * Builds a deterministic, wallet-scoped idempotency key aligned with the
 * `(owner_id, trader_wallet_id, tx_signature)` unique index in migration 0006.
 * Allows different tracked wallets to record the same Solana transaction while
 * preventing duplicate events for the same wallet.
 */
export function buildTraderEventIdempotencyKey(
  sourceAdapter: TraderEventRow["source_adapter"],
  traderWalletId: string,
  txSignature: string,
): string {
  return `${sourceAdapter}:${traderWalletId.trim()}:${txSignature.trim()}`;
}

export class FaveloDatabaseRepository {
  private readonly client: SupabaseClient | null;
  private readonly ownerId: string | null;

  constructor(client: SupabaseClient | null, ownerId: string | null) {
    this.client = client;
    this.ownerId = ownerId;
  }

  private ensureReady(): DbResult<{ client: SupabaseClient; ownerId: string }> {
    assertPaperTradingOnly();
    if (!this.client) {
      return {
        ok: false,
        error: {
          code: "UNCONFIGURED",
          message: "Supabase client is not configured.",
        },
      };
    }
    if (!this.ownerId) {
      return {
        ok: false,
        error: {
          code: "UNAUTHENTICATED",
          message: "Sign in required for RLS-protected database access.",
        },
      };
    }
    return { ok: true, data: { client: this.client, ownerId: this.ownerId } };
  }

  // ---------------------------------------------------------------------------
  // Full Dashboard Snapshot (all 11 tables)
  // ---------------------------------------------------------------------------
  public async loadDashboardSnapshot(): Promise<DbResult<PersistedDashboardSnapshot>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const [
        tradersRes,
        walletsRes,
        perfRes,
        eventsRes,
        signalsRes,
        positionsRes,
        ordersRes,
        riskRes,
        balanceRes,
        logsRes,
        sysRes,
      ] = await Promise.all([
        client.from("tracked_traders").select("*").eq("owner_id", ownerId).order("created_at", { ascending: false }),
        client.from("trader_wallets").select("*").eq("owner_id", ownerId).order("created_at", { ascending: false }),
        client.from("trader_performance").select("*").eq("owner_id", ownerId).order("realized_pnl_pct", { ascending: false }),
        client.from("trader_events").select("*").eq("owner_id", ownerId).order("observed_at", { ascending: false }).limit(25),
        client.from("copy_signals").select("*").eq("owner_id", ownerId).order("created_at", { ascending: false }).limit(25),
        client.from("bot_positions").select("*").eq("owner_id", ownerId).eq("status", "open").order("opened_at", { ascending: false }),
        client.from("bot_orders").select("*").eq("owner_id", ownerId).order("created_at", { ascending: false }).limit(25),
        client.from("risk_settings").select("*").eq("owner_id", ownerId).maybeSingle(),
        client.from("wallet_balances").select("*").eq("owner_id", ownerId).order("recorded_at", { ascending: false }).limit(1).maybeSingle(),
        client.from("execution_logs").select("*").eq("owner_id", ownerId).order("created_at", { ascending: false }).limit(40),
        client.from("system_settings").select("*").eq("owner_id", ownerId).maybeSingle(),
      ]);

      const firstError =
        tradersRes.error ??
        walletsRes.error ??
        perfRes.error ??
        eventsRes.error ??
        signalsRes.error ??
        positionsRes.error ??
        ordersRes.error ??
        riskRes.error ??
        balanceRes.error ??
        logsRes.error ??
        sysRes.error;

      if (firstError) {
        return { ok: false, error: classifyDbError(firstError) };
      }

      return {
        ok: true,
        data: {
          traders: (tradersRes.data ?? []) as TrackedTraderRow[],
          wallets: (walletsRes.data ?? []) as TraderWalletRow[],
          performance: (perfRes.data ?? []) as TraderPerformanceRow[],
          events: (eventsRes.data ?? []) as TraderEventRow[],
          signals: (signalsRes.data ?? []) as CopySignalRow[],
          positions: (positionsRes.data ?? []) as BotPositionRow[],
          orders: (ordersRes.data ?? []) as BotOrderRow[],
          riskSettings: (riskRes.data ?? null) as RiskSettingsRow | null,
          latestBalance: (balanceRes.data ?? null) as WalletBalanceRow | null,
          logs: (logsRes.data ?? []) as ExecutionLogRow[],
          systemSettings: (sysRes.data ?? null) as SystemSettingsRow | null,
        },
      };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 1. tracked_traders
  // ---------------------------------------------------------------------------
  public async addTrackedTrader(input: {
    displayName: string;
    notes?: string;
    isDemo?: boolean;
    discoverySource?: "pumpfun" | "solana-rpc" | "manual" | "fomo";
    sourceHandle?: string | null;
    sourceMetadata?: Record<string, unknown>;
  }): Promise<DbResult<TrackedTraderRow | null>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    const name = input.displayName.trim();
    if (name.length < 2 || name.length > 60) {
      return {
        ok: false,
        error: { code: "VALIDATION", message: "Trader name must be between 2 and 60 characters." },
      };
    }

    try {
      const { data, error } = await client
        .from("tracked_traders")
        .insert({
          owner_id: ownerId,
          display_name: name,
          status: "active",
          notes: input.notes ?? null,
          is_demo: Boolean(input.isDemo),
          discovery_source: input.discoverySource ?? "manual",
          source_handle: input.sourceHandle ?? null,
          source_metadata: input.sourceMetadata ?? {},
        })
        .select("*")
        .single();

      if (error) {
        const classified = classifyDbError(error);
        if (classified.code === "DUPLICATE") {
          return { ok: true, data: null, duplicate: true };
        }
        return { ok: false, error: classified };
      }
      return { ok: true, data: data as TrackedTraderRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async removeTrackedTrader(traderId: string): Promise<DbResult<{ id: string }>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { error } = await client
        .from("tracked_traders")
        .delete()
        .eq("id", traderId)
        .eq("owner_id", ownerId);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: { id: traderId } };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 2. trader_wallets (public address only — seed phrases blocked)
  // ---------------------------------------------------------------------------
  public async addTraderWallet(input: {
    traderId: string;
    publicAddress: string;
    label?: string;
    verificationStatus?: "verified" | "unverified";
    verificationSource?: string | null;
  }): Promise<DbResult<TraderWalletRow | null>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    const validation = validateTrackedWalletAddress(input.publicAddress);
    if (!validation.valid) {
      return {
        ok: false,
        error: { code: "VALIDATION", message: validation.error ?? "Invalid Solana public address." },
      };
    }

    const verificationStatus = input.verificationStatus ?? "unverified";

    try {
      const { data, error } = await client
        .from("trader_wallets")
        .insert({
          trader_id: input.traderId,
          owner_id: ownerId,
          public_address: input.publicAddress.trim(),
          chain: "solana",
          label: input.label ?? null,
          is_active: true,
          verification_status: verificationStatus,
          verification_source: verificationStatus === "verified" ? (input.verificationSource ?? "manual") : null,
          verified_at: verificationStatus === "verified" ? new Date().toISOString() : null,
        })
        .select("*")
        .single();

      if (error) {
        const classified = classifyDbError(error);
        if (classified.code === "DUPLICATE") {
          return { ok: true, data: null, duplicate: true };
        }
        return { ok: false, error: classified };
      }
      return { ok: true, data: data as TraderWalletRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 3. trader_performance
  // ---------------------------------------------------------------------------
  public async upsertTraderPerformance(input: {
    traderId: string;
    windowLabel: TraderPerformanceRow["window_label"];
    realizedPnlPct: number;
    winratePct: number;
    totalTrades: number;
    volumeSol: number;
  }): Promise<DbResult<TraderPerformanceRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    if (input.winratePct < 0 || input.winratePct > 100 || input.totalTrades < 0) {
      return {
        ok: false,
        error: { code: "VALIDATION", message: "Invalid trader performance metrics." },
      };
    }

    try {
      const { data, error } = await client
        .from("trader_performance")
        .upsert(
          {
            trader_id: input.traderId,
            owner_id: ownerId,
            window_label: input.windowLabel,
            realized_pnl_pct: input.realizedPnlPct,
            winrate_pct: input.winratePct,
            total_trades: input.totalTrades,
            volume_sol: input.volumeSol,
          },
          { onConflict: "trader_id,window_label" },
        )
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as TraderPerformanceRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 4. trader_events (duplicate-event protected via idempotency_key AND
  //    multi-wallet-safe UNIQUE (owner_id, trader_wallet_id, tx_signature))
  // ---------------------------------------------------------------------------
  public async recordTraderEvent(input: {
    traderWalletId: string;
    sourceAdapter: TraderEventRow["source_adapter"];
    /** Optional explicit key; defaults to wallet-scoped `source:traderWalletId:txSignature`. */
    idempotencyKey?: string;
    txSignature: string;
    slot: number;
    tokenMint: string;
    tokenSymbol?: string;
    side: "BUY" | "SELL";
    amountSol: number;
    tokenAmount?: number | null;
    classification?: "BUY" | "SELL" | "PARTIAL_SELL" | "UNKNOWN";
    confidence?: number;
    finality?: "processed" | "confirmed" | "finalized";
    partialSellPct?: number | null;
    discrepancies?: string[];
    providerMetadata?: Record<string, unknown>;
    detectedAt?: string;
  }): Promise<DbResult<TraderEventRow | null>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    const traderWalletId = input.traderWalletId.trim();
    const txSignature = input.txSignature.trim();
    const idempotencyKey = (
      input.idempotencyKey ??
      buildTraderEventIdempotencyKey(input.sourceAdapter, traderWalletId, txSignature)
    ).trim();

    if (
      !traderWalletId ||
      !txSignature ||
      !idempotencyKey ||
      input.slot < 0 ||
      input.amountSol < 0
    ) {
      return {
        ok: false,
        error: { code: "VALIDATION", message: "Invalid trader event payload." },
      };
    }

    const row: Record<string, unknown> = {
      owner_id: ownerId,
      trader_wallet_id: traderWalletId,
      source_adapter: input.sourceAdapter,
      idempotency_key: idempotencyKey,
      tx_signature: txSignature,
      slot: input.slot,
      token_mint: input.tokenMint.trim(),
      token_symbol: input.tokenSymbol ?? null,
      side: input.side,
      amount_sol: input.amountSol,
    };

    if (input.tokenAmount !== undefined) row["token_amount"] = input.tokenAmount;
    if (input.classification !== undefined) row["classification"] = input.classification;
    if (input.confidence !== undefined) row["confidence"] = input.confidence;
    if (input.finality !== undefined) row["finality"] = input.finality;
    if (input.partialSellPct !== undefined) row["partial_sell_pct"] = input.partialSellPct;
    if (input.discrepancies !== undefined) row["discrepancies"] = input.discrepancies;
    if (input.providerMetadata !== undefined) row["provider_metadata"] = input.providerMetadata;
    if (input.detectedAt !== undefined) row["detected_at"] = input.detectedAt;

    try {
      const { data, error } = await client
        .from("trader_events")
        .insert(row)
        .select("*")
        .single();

      if (error) {
        const classified = classifyDbError(error);
        if (classified.code === "DUPLICATE") {
          return { ok: true, data: null, duplicate: true };
        }
        return { ok: false, error: classified };
      }

      return { ok: true, data: data as TraderEventRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 5. copy_signals (duplicate-event protected via idempotency_key)
  // ---------------------------------------------------------------------------
  public async recordCopySignal(input: {
    traderEventId: string;
    idempotencyKey: string;
    tokenMint: string;
    tokenSymbol: string;
    side: "BUY" | "SELL";
    riskLevel: CopySignalRow["risk_level"];
    riskScore: number;
    decision: CopySignalRow["decision"];
    rejectionReason?: string;
  }): Promise<DbResult<CopySignalRow | null>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("copy_signals")
        .insert({
          owner_id: ownerId,
          trader_event_id: input.traderEventId,
          idempotency_key: input.idempotencyKey.trim(),
          token_mint: input.tokenMint.trim(),
          token_symbol: input.tokenSymbol.trim(),
          side: input.side,
          risk_level: input.riskLevel,
          risk_score: input.riskScore,
          decision: input.decision,
          rejection_reason: input.rejectionReason ?? null,
        })
        .select("*")
        .single();

      if (error) {
        const classified = classifyDbError(error);
        if (classified.code === "DUPLICATE") {
          return { ok: true, data: null, duplicate: true };
        }
        return { ok: false, error: classified };
      }
      return { ok: true, data: data as CopySignalRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 6. bot_positions (PAPER ONLY)
  // ---------------------------------------------------------------------------
  public async openPaperPosition(input: {
    tokenMint: string;
    tokenSymbol: string;
    tokenName: string;
    entryPriceSol: number;
    sizeSol: number;
    emergencyStopped: boolean;
    signalId?: string;
    /** Phase 5 optional lineage & simulated execution fields */
    sourceTraderId?: string | null;
    sourceTraderName?: string | null;
    sourceWalletAddress?: string | null;
    sourceTxSignature?: string | null;
    tokenQuantity?: number;
    feesPaidSol?: number;
    avgSlippageBps?: number;
  }): Promise<DbResult<BotPositionRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    if (input.emergencyStopped) {
      return {
        ok: false,
        error: {
          code: "STOP_ACTIVE",
          message: "Emergency STOP is active: opening new paper positions is blocked.",
        },
      };
    }

    if (input.entryPriceSol <= 0 || input.sizeSol <= 0) {
      return {
        ok: false,
        error: { code: "VALIDATION", message: "Entry price and size must be greater than 0." },
      };
    }

    const row: Record<string, unknown> = {
      owner_id: ownerId,
      signal_id: input.signalId ?? null,
      execution_mode: "PAPER",
      token_mint: input.tokenMint,
      token_symbol: input.tokenSymbol,
      token_name: input.tokenName,
      entry_price_sol: input.entryPriceSol,
      current_price_sol: input.entryPriceSol,
      size_sol: input.sizeSol,
      status: "open",
    };

    if (input.sourceTraderId !== undefined) row["source_trader_id"] = input.sourceTraderId;
    if (input.sourceTraderName !== undefined) row["source_trader_name"] = input.sourceTraderName;
    if (input.sourceWalletAddress !== undefined) {
      row["source_wallet_address"] = input.sourceWalletAddress;
    }
    if (input.sourceTxSignature !== undefined) {
      row["source_tx_signature"] = input.sourceTxSignature;
    }
    if (input.tokenQuantity !== undefined) {
      row["initial_size_sol"] = input.sizeSol;
      row["token_quantity"] = input.tokenQuantity;
      row["initial_token_quantity"] = input.tokenQuantity;
      row["is_simulated"] = true;
    }
    if (input.feesPaidSol !== undefined) row["fees_paid_sol"] = input.feesPaidSol;
    if (input.avgSlippageBps !== undefined) row["avg_slippage_bps"] = input.avgSlippageBps;

    try {
      const { data, error } = await client
        .from("bot_positions")
        .insert(row)
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as BotPositionRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async updatePaperPositionPartialExit(input: {
    positionId: string;
    remainingSizeSol: number;
    remainingTokenQuantity: number;
    currentPriceSol: number;
    cumulativeRealizedPnlSol: number;
    cumulativeFeesPaidSol: number;
    partialExitCount: number;
  }): Promise<DbResult<BotPositionRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("bot_positions")
        .update({
          size_sol: Math.max(0.000000001, input.remainingSizeSol),
          token_quantity: Math.max(0, input.remainingTokenQuantity),
          current_price_sol: input.currentPriceSol,
          realized_pnl_sol: input.cumulativeRealizedPnlSol,
          fees_paid_sol: Math.max(0, input.cumulativeFeesPaidSol),
          partial_exit_count: Math.max(1, Math.floor(input.partialExitCount)),
        })
        .eq("id", input.positionId)
        .eq("owner_id", ownerId)
        .eq("execution_mode", "PAPER")
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as BotPositionRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async closePaperPosition(input: {
    positionId: string;
    realizedPnlSol: number;
    exitPriceSol?: number;
    feesPaidSol?: number;
    closeReason?: BotPositionRow["close_reason"];
  }): Promise<DbResult<BotPositionRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    const patch: Record<string, unknown> = {
      status: "closed",
      realized_pnl_sol: input.realizedPnlSol,
      closed_at: new Date().toISOString(),
    };
    if (input.exitPriceSol !== undefined) {
      patch["exit_price_sol"] = input.exitPriceSol;
      patch["current_price_sol"] = input.exitPriceSol;
      patch["token_quantity"] = 0;
    }
    if (input.feesPaidSol !== undefined) patch["fees_paid_sol"] = input.feesPaidSol;
    if (input.closeReason !== undefined) patch["close_reason"] = input.closeReason;

    try {
      const { data, error } = await client
        .from("bot_positions")
        .update(patch)
        .eq("id", input.positionId)
        .eq("owner_id", ownerId)
        .eq("execution_mode", "PAPER")
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as BotPositionRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listClosedPaperPositions(limit = 50): Promise<DbResult<BotPositionRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("bot_positions")
        .select("*")
        .eq("owner_id", ownerId)
        .eq("status", "closed")
        .order("closed_at", { ascending: false })
        .limit(Math.min(Math.max(1, Math.floor(limit)), 100));

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as BotPositionRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 7. bot_orders (PAPER ONLY — rejects LIVE & duplicate idempotency keys)
  // ---------------------------------------------------------------------------
  public async recordPaperOrder(input: {
    idempotencyKey: string;
    mode: "PAPER" | "LIVE";
    side: "BUY" | "SELL";
    tokenMint: string;
    tokenSymbol: string;
    requestedSol: number;
    executedPriceSol?: number;
    emergencyStopped: boolean;
    positionId?: string;
    signalId?: string;
    /** Phase 5 optional simulated execution & per-wallet tx idempotency fields */
    sourceWalletAddress?: string | null;
    sourceTxSignature?: string | null;
    actionType?: "BUY" | "SELL" | "PARTIAL_SELL" | "EMERGENCY_EXIT";
    tokenQuantity?: number;
    referencePriceSol?: number;
    slippageBps?: number;
    feeSol?: number;
    realizedPnlSol?: number;
    status?: BotOrderRow["status"];
    errorMessage?: string | null;
  }): Promise<DbResult<BotOrderRow | null>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    if (input.mode === "LIVE") {
      return {
        ok: false,
        error: {
          code: "LIVE_TRADING_BLOCKED",
          message: "Live trading is permanently disabled (PAPER TRADING ONLY).",
        },
      };
    }

    if (input.emergencyStopped && input.side === "BUY") {
      return {
        ok: false,
        error: {
          code: "STOP_ACTIVE",
          message: "Emergency STOP is active: all new paper buys are halted.",
        },
      };
    }

    if (input.requestedSol <= 0) {
      return {
        ok: false,
        error: { code: "VALIDATION", message: "Order size must be greater than 0 SOL." },
      };
    }

    const row: Record<string, unknown> = {
      owner_id: ownerId,
      position_id: input.positionId ?? null,
      signal_id: input.signalId ?? null,
      idempotency_key: input.idempotencyKey.trim(),
      execution_mode: "PAPER",
      side: input.side,
      token_mint: input.tokenMint.trim(),
      token_symbol: input.tokenSymbol.trim(),
      requested_sol: input.requestedSol,
      executed_price_sol: input.executedPriceSol ?? null,
      status: input.status ?? "simulated_filled",
    };

    if (input.errorMessage !== undefined) row["error_message"] = input.errorMessage;
    if (input.sourceWalletAddress !== undefined) {
      row["source_wallet_address"] = input.sourceWalletAddress;
    }
    if (input.sourceTxSignature !== undefined) {
      row["source_tx_signature"] = input.sourceTxSignature;
    }
    if (input.actionType !== undefined) {
      row["action_type"] = input.actionType;
      row["is_simulated"] = true;
    }
    if (input.tokenQuantity !== undefined) row["token_quantity"] = input.tokenQuantity;
    if (input.referencePriceSol !== undefined) row["reference_price_sol"] = input.referencePriceSol;
    if (input.slippageBps !== undefined) row["slippage_bps"] = input.slippageBps;
    if (input.feeSol !== undefined) row["fee_sol"] = input.feeSol;
    if (input.realizedPnlSol !== undefined) row["realized_pnl_sol"] = input.realizedPnlSol;

    try {
      const { data, error } = await client
        .from("bot_orders")
        .insert(row)
        .select("*")
        .single();

      if (error) {
        const classified = classifyDbError(error);
        if (classified.code === "DUPLICATE") {
          return { ok: true, data: null, duplicate: true };
        }
        return { ok: false, error: classified };
      }
      return { ok: true, data: data as BotOrderRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 8. risk_settings
  // ---------------------------------------------------------------------------
  public async saveRiskSettings(settings: RiskSettingsState): Promise<DbResult<RiskSettingsRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    const validationError = validateRiskSettings(settings);
    if (validationError) {
      return { ok: false, error: { code: "VALIDATION", message: validationError } };
    }

    try {
      const { data, error } = await client
        .from("risk_settings")
        .upsert(
          {
            owner_id: ownerId,
            risk_per_trade_pct: settings.riskPerTradePct,
            max_position_size_pct: settings.maxPositionSizePct,
            stop_loss_pct: settings.stopLossPct,
            take_profit_pct: settings.takeProfitPct,
            daily_loss_limit_pct: settings.dailyLossLimitPct,
            max_open_positions: settings.maxOpenPositions,
            risk_mode: settings.riskMode,
            verified_tokens_only: settings.verifiedTokensOnly,
            anti_scam_filter: settings.antiScamFilter,
          },
          { onConflict: "owner_id" },
        )
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as RiskSettingsRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 9. wallet_balances (PAPER ONLY)
  // ---------------------------------------------------------------------------
  public async recordWalletBalance(input: {
    totalSol: number;
    availableSol: number;
    realizedPnlSol: number;
    unrealizedPnlSol: number;
  }): Promise<DbResult<WalletBalanceRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    if (input.totalSol < 0 || input.availableSol < 0) {
      return {
        ok: false,
        error: { code: "VALIDATION", message: "Wallet balances cannot be negative." },
      };
    }

    try {
      const { data, error } = await client
        .from("wallet_balances")
        .insert({
          owner_id: ownerId,
          execution_mode: "PAPER",
          total_sol: input.totalSol,
          available_sol: input.availableSol,
          realized_pnl_sol: input.realizedPnlSol,
          unrealized_pnl_sol: input.unrealizedPnlSol,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as WalletBalanceRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 10. execution_logs
  // ---------------------------------------------------------------------------
  public async appendExecutionLog(input: {
    level: ExecutionLogRow["level"];
    moduleName: string;
    message: string;
    metadata?: Record<string, unknown>;
  }): Promise<DbResult<ExecutionLogRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("execution_logs")
        .insert({
          owner_id: ownerId,
          level: input.level,
          module_name: input.moduleName,
          message: input.message,
          metadata: input.metadata ?? {},
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as ExecutionLogRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 11. system_settings (PAPER_ONLY + live_trading_enabled = false enforced)
  // ---------------------------------------------------------------------------
  public async saveSystemSettings(input: {
    emergencyStopActive: boolean;
    lastProcessedSlot?: number;
  }): Promise<DbResult<SystemSettingsRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("system_settings")
        .upsert(
          {
            owner_id: ownerId,
            trading_mode: "PAPER_ONLY",
            live_trading_enabled: false,
            emergency_stop_active: input.emergencyStopActive,
            last_processed_slot: input.lastProcessedSlot ?? 0,
            last_heartbeat_at: new Date().toISOString(),
          },
          { onConflict: "owner_id" },
        )
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as SystemSettingsRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 12. trader_scores (Phase 2 explainable scoring persistence)
  // ---------------------------------------------------------------------------
  public async saveTraderScore(input: {
    traderId: string;
    score: number;
    classification: TraderScoreRow["classification"];
    breakdown: Record<string, number>;
    explanations: string[];
  }): Promise<DbResult<TraderScoreRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    if (input.score < 0 || input.score > 100) {
      return {
        ok: false,
        error: { code: "VALIDATION", message: "Trader score must be between 0 and 100." },
      };
    }

    try {
      const { data, error } = await client
        .from("trader_scores")
        .upsert(
          {
            trader_id: input.traderId,
            owner_id: ownerId,
            score: Math.round(input.score),
            classification: input.classification,
            breakdown: input.breakdown,
            explanations: input.explanations,
            scored_at: new Date().toISOString(),
          },
          { onConflict: "trader_id" },
        )
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as TraderScoreRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 13. wallet_sync_checkpoints (Phase 3 incremental & backfill cursor persistence)
  // ---------------------------------------------------------------------------
  public async listWalletSyncCheckpoints(): Promise<DbResult<WalletSyncCheckpointRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("wallet_sync_checkpoints")
        .select("*")
        .eq("owner_id", ownerId)
        .order("last_synced_at", { ascending: false });

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as WalletSyncCheckpointRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async saveWalletSyncCheckpoint(input: {
    traderId: string;
    walletAddress: string;
    lastSignature: string | null;
    backfillCursor: string | null;
    backfillCompleted: boolean;
    lastSlot: number | null;
    lastSyncedAt: string | null;
    totalEventsIngested: number;
    consecutiveFailures: number;
    lastError: string | null;
  }): Promise<DbResult<WalletSyncCheckpointRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    const validation = validateTrackedWalletAddress(input.walletAddress);
    if (!validation.valid) {
      return {
        ok: false,
        error: { code: "VALIDATION", message: validation.error ?? "Invalid wallet address." },
      };
    }

    try {
      const { data, error } = await client
        .from("wallet_sync_checkpoints")
        .upsert(
          {
            owner_id: ownerId,
            trader_id: input.traderId,
            wallet_address: input.walletAddress.trim(),
            last_signature: input.lastSignature,
            backfill_cursor: input.backfillCursor,
            backfill_completed: input.backfillCompleted,
            last_slot: input.lastSlot,
            last_synced_at: input.lastSyncedAt,
            total_events_ingested: Math.max(0, Math.floor(input.totalEventsIngested)),
            consecutive_failures: Math.max(0, Math.floor(input.consecutiveFailures)),
            last_error: input.lastError,
          },
          { onConflict: "owner_id,wallet_address" },
        )
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as WalletSyncCheckpointRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 14. Phase 5 Schema Verification (read-only column probe under authenticated RLS)
  // ---------------------------------------------------------------------------
  public async verifyPhase5Schema(): Promise<DbResult<Phase5SchemaVerificationReport>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client } = ready.data;

    const checks: Array<{ table: string; columns: string }> = [
      {
        table: "bot_positions",
        columns:
          "id,source_trader_id,source_trader_name,source_wallet_address,source_tx_signature,initial_size_sol,token_quantity,fees_paid_sol,avg_slippage_bps,partial_exit_count,exit_price_sol,close_reason,is_simulated",
      },
      {
        table: "bot_orders",
        columns:
          "id,source_wallet_address,source_tx_signature,action_type,token_quantity,reference_price_sol,slippage_bps,fee_sol,realized_pnl_sol,is_simulated",
      },
      {
        table: "risk_settings",
        columns:
          "id,max_exposure_per_trader_pct,min_liquidity_sol,max_slippage_bps,pause_on_provider_outage,emergency_paper_exit_enabled",
      },
      {
        table: "system_settings",
        columns: "id,auto_trading_enabled,emergency_paper_exit_enabled,emergency_stop_active",
      },
    ];

    const results: Phase5SchemaVerificationReport["tables"] = [];
    for (const check of checks) {
      try {
        const { error } = await client.from(check.table).select(check.columns).limit(1);
        if (error) {
          results.push({
            table: check.table,
            ok: false,
            detail: classifyDbError(error).message,
          });
        } else {
          results.push({
            table: check.table,
            ok: true,
            detail: "Phase 5 columns verified under authenticated RLS.",
          });
        }
      } catch (err) {
        results.push({
          table: check.table,
          ok: false,
          detail: classifyDbError(err).message,
        });
      }
    }

    return {
      ok: true,
      data: {
        checkedAt: new Date().toISOString(),
        allPresent: results.every((r) => r.ok),
        tables: results,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 15. system_incidents (Phase 6 outage & recovery history)
  // ---------------------------------------------------------------------------
  public async recordSystemIncident(input: {
    component: SystemIncidentRow["component"];
    severity: SystemIncidentRow["severity"];
    status?: SystemIncidentRow["status"];
    title: string;
    detail: string;
    retryCount?: number;
    circuitBreakerState?: SystemIncidentRow["circuit_breaker_state"];
    metadata?: Record<string, unknown>;
  }): Promise<DbResult<SystemIncidentRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("system_incidents")
        .insert({
          owner_id: ownerId,
          component: input.component,
          severity: input.severity,
          status: input.status ?? "open",
          title: input.title,
          detail: input.detail,
          retry_count: Math.max(0, Math.floor(input.retryCount ?? 0)),
          circuit_breaker_state: input.circuitBreakerState ?? null,
          metadata: input.metadata ?? {},
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as SystemIncidentRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listSystemIncidents(limit = 40): Promise<DbResult<SystemIncidentRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("system_incidents")
        .select("*")
        .eq("owner_id", ownerId)
        .order("occurred_at", { ascending: false })
        .limit(limit);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as SystemIncidentRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async resolveSystemIncidents(
    component: SystemIncidentRow["component"],
  ): Promise<DbResult<number>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("system_incidents")
        .update({ status: "recovered", recovered_at: new Date().toISOString() })
        .eq("owner_id", ownerId)
        .eq("component", component)
        .eq("status", "open")
        .select("id");

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: Array.isArray(data) ? data.length : 0 };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 16. provider_health_history (Phase 6 provider latency & availability history)
  // ---------------------------------------------------------------------------
  public async recordProviderHealth(input: {
    provider: ProviderHealthHistoryRow["provider"];
    status: ProviderHealthHistoryRow["status"];
    latencyMs: number | null;
    errorMessage?: string | null;
  }): Promise<DbResult<ProviderHealthHistoryRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("provider_health_history")
        .insert({
          owner_id: ownerId,
          provider: input.provider,
          status: input.status,
          latency_ms: input.latencyMs !== null ? Math.max(0, Math.round(input.latencyMs)) : null,
          error_message: input.errorMessage ?? null,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as ProviderHealthHistoryRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listProviderHealthHistory(
    limit = 60,
  ): Promise<DbResult<ProviderHealthHistoryRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("provider_health_history")
        .select("*")
        .eq("owner_id", ownerId)
        .order("checked_at", { ascending: false })
        .limit(limit);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as ProviderHealthHistoryRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 17. worker_heartbeats (Phase 6 processing cycle telemetry)
  // ---------------------------------------------------------------------------
  public async recordWorkerHeartbeat(input: {
    workerName?: string;
    status: WorkerHeartbeatRow["status"];
    cycleDurationMs: number;
    expectedIntervalMs: number;
    missedCycles: number;
    walletsSynced: number;
    eventsIngested: number;
    lastError?: string | null;
  }): Promise<DbResult<WorkerHeartbeatRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("worker_heartbeats")
        .insert({
          owner_id: ownerId,
          worker_name: input.workerName ?? "favelo-sync-worker",
          status: input.status,
          cycle_duration_ms: Math.max(0, Math.round(input.cycleDurationMs)),
          expected_interval_ms: Math.max(1000, Math.round(input.expectedIntervalMs)),
          missed_cycles: Math.max(0, Math.floor(input.missedCycles)),
          wallets_synced: Math.max(0, Math.floor(input.walletsSynced)),
          events_ingested: Math.max(0, Math.floor(input.eventsIngested)),
          last_error: input.lastError ?? null,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as WorkerHeartbeatRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listWorkerHeartbeats(limit = 30): Promise<DbResult<WorkerHeartbeatRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("worker_heartbeats")
        .select("*")
        .eq("owner_id", ownerId)
        .order("recorded_at", { ascending: false })
        .limit(limit);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as WorkerHeartbeatRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 18. bot_notifications (Phase 6 zero-cost internal alert feed)
  // ---------------------------------------------------------------------------
  public async recordNotification(input: {
    category: BotNotificationRow["category"];
    severity: BotNotificationRow["severity"];
    title: string;
    message: string;
    metadata?: Record<string, unknown>;
  }): Promise<DbResult<BotNotificationRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("bot_notifications")
        .insert({
          owner_id: ownerId,
          category: input.category,
          severity: input.severity,
          title: input.title,
          message: input.message,
          is_read: false,
          metadata: input.metadata ?? {},
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as BotNotificationRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listNotifications(limit = 50): Promise<DbResult<BotNotificationRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("bot_notifications")
        .select("*")
        .eq("owner_id", ownerId)
        .order("created_at", { ascending: false })
        .limit(limit);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as BotNotificationRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async markNotificationRead(id: string): Promise<DbResult<boolean>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { error } = await client
        .from("bot_notifications")
        .update({ is_read: true })
        .eq("owner_id", ownerId)
        .eq("id", id);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: true };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 19. trader_scoring_configs (Phase 7 scoring weights & version)
  // ---------------------------------------------------------------------------
  public async saveTraderScoringConfig(input: {
    version: string;
    weights: Record<string, number>;
    minSampleSize: number;
    highConfidenceSampleSize: number;
    staleAfterHours: number;
  }): Promise<DbResult<TraderScoringConfigRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("trader_scoring_configs")
        .insert({
          owner_id: ownerId,
          version: input.version,
          is_active: true,
          weights: input.weights,
          min_sample_size: input.minSampleSize,
          high_confidence_sample_size: input.highConfidenceSampleSize,
          stale_after_hours: input.staleAfterHours,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as TraderScoringConfigRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 20. trader_scoring_history (Phase 7 explainable score snapshots)
  // ---------------------------------------------------------------------------
  public async recordTraderScoreHistory(input: {
    traderId: string;
    configVersion: string;
    overallScore: number;
    rankingCategory: string;
    confidenceLevel: "LOW" | "MEDIUM" | "HIGH";
    confidenceScore: number;
    sampleSize: number;
    dataCoveragePct: number;
    metricScores: Record<string, unknown>;
    positiveFactors: string[];
    negativeFactors: string[];
    dataQualityWarnings: string[];
    walletPerformanceSummary: Record<string, unknown> | null;
    copyPerformanceSummary: Record<string, unknown> | null;
  }): Promise<DbResult<TraderScoringHistoryRow>> {
    assertPaperTradingOnly();
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("trader_scoring_history")
        .insert({
          owner_id: ownerId,
          trader_id: input.traderId,
          config_version: input.configVersion,
          execution_mode: "PAPER",
          overall_score: input.overallScore,
          ranking_category: input.rankingCategory,
          confidence_level: input.confidenceLevel,
          confidence_score: input.confidenceScore,
          sample_size: input.sampleSize,
          data_coverage_pct: input.dataCoveragePct,
          metric_scores: input.metricScores,
          positive_factors: input.positiveFactors,
          negative_factors: input.negativeFactors,
          data_quality_warnings: input.dataQualityWarnings,
          wallet_performance_summary: input.walletPerformanceSummary,
          copy_performance_summary: input.copyPerformanceSummary,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as TraderScoringHistoryRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listTraderScoreHistory(limit = 50): Promise<DbResult<TraderScoringHistoryRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("trader_scoring_history")
        .select("*")
        .eq("owner_id", ownerId)
        .order("computed_at", { ascending: false })
        .limit(limit);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as TraderScoringHistoryRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 21. trader_copy_settings (Phase 7 per-trader copy controls)
  // ---------------------------------------------------------------------------
  public async upsertTraderCopySettings(input: {
    traderId: string;
    copyEnabled: boolean;
    isPaused: boolean;
    pauseReason: string | null;
    positionSizeMultiplier: number;
    maxExposurePct: number;
    maxOpenPositions: number;
    maxSlippageBps: number;
    minLiquiditySol: number;
    individualRiskLimitPct: number;
    activatedByUserAt: string | null;
  }): Promise<DbResult<TraderCopySettingsRow>> {
    assertPaperTradingOnly();
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("trader_copy_settings")
        .upsert(
          {
            owner_id: ownerId,
            trader_id: input.traderId,
            execution_mode: "PAPER",
            copy_enabled: input.copyEnabled,
            is_paused: input.isPaused,
            pause_reason: input.pauseReason,
            position_size_multiplier: input.positionSizeMultiplier,
            max_exposure_pct: input.maxExposurePct,
            max_open_positions: input.maxOpenPositions,
            max_slippage_bps: input.maxSlippageBps,
            min_liquidity_sol: input.minLiquiditySol,
            individual_risk_limit_pct: input.individualRiskLimitPct,
            activated_by_user_at: input.activatedByUserAt,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "owner_id,trader_id" },
        )
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as TraderCopySettingsRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listTraderCopySettings(): Promise<DbResult<TraderCopySettingsRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("trader_copy_settings")
        .select("*")
        .eq("owner_id", ownerId)
        .order("updated_at", { ascending: false });

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as TraderCopySettingsRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 22. allocation_recommendations (Phase 7 suggested PAPER allocation snapshots)
  // ---------------------------------------------------------------------------
  public async recordAllocationRecommendation(input: {
    totalPaperCapitalSol: number;
    totalSuggestedSol: number;
    totalActualSol: number;
    recommendations: unknown[];
    constraintsApplied: string[];
  }): Promise<DbResult<AllocationRecommendationRow>> {
    assertPaperTradingOnly();
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("allocation_recommendations")
        .insert({
          owner_id: ownerId,
          execution_mode: "PAPER",
          total_paper_capital_sol: input.totalPaperCapitalSol,
          total_suggested_sol: input.totalSuggestedSol,
          total_actual_sol: input.totalActualSol,
          recommendations: input.recommendations,
          constraints_applied: input.constraintsApplied,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as AllocationRecommendationRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 23. performance_change_alerts (Phase 7 deterioration & risk shift alerts)
  // ---------------------------------------------------------------------------
  public async recordPerformanceChangeAlert(input: {
    traderId: string;
    alertType: string;
    severity: "info" | "warn" | "critical";
    title: string;
    explanation: string;
    metricsSnapshot: Record<string, unknown>;
  }): Promise<DbResult<PerformanceChangeAlertRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("performance_change_alerts")
        .insert({
          owner_id: ownerId,
          trader_id: input.traderId,
          alert_type: input.alertType,
          severity: input.severity,
          title: input.title,
          explanation: input.explanation,
          metrics_snapshot: input.metricsSnapshot,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as PerformanceChangeAlertRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listPerformanceChangeAlerts(
    limit = 40,
  ): Promise<DbResult<PerformanceChangeAlertRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("performance_change_alerts")
        .select("*")
        .eq("owner_id", ownerId)
        .order("detected_at", { ascending: false })
        .limit(limit);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as PerformanceChangeAlertRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 24. strategy_evaluation_runs (Phase 7 chronological train/test results)
  // ---------------------------------------------------------------------------
  public async recordStrategyEvaluationRun(input: {
    configVersion: string;
    trainSampleSize: number;
    testSampleSize: number;
    dataCoveragePct: number;
    lookAheadBiasFree: boolean;
    optimizedReturnPct: number | null;
    baselineReturnPct: number | null;
    optimizedMaxDrawdownPct: number | null;
    baselineMaxDrawdownPct: number | null;
    overfittingRisk: "LOW" | "MODERATE" | "HIGH" | "INSUFFICIENT_DATA";
    summary: Record<string, unknown>;
  }): Promise<DbResult<StrategyEvaluationRunRow>> {
    assertPaperTradingOnly();
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("strategy_evaluation_runs")
        .insert({
          owner_id: ownerId,
          execution_mode: "PAPER",
          config_version: input.configVersion,
          train_sample_size: input.trainSampleSize,
          test_sample_size: input.testSampleSize,
          data_coverage_pct: input.dataCoveragePct,
          look_ahead_bias_free: input.lookAheadBiasFree,
          optimized_return_pct: input.optimizedReturnPct,
          baseline_return_pct: input.baselineReturnPct,
          optimized_max_drawdown_pct: input.optimizedMaxDrawdownPct,
          baseline_max_drawdown_pct: input.baselineMaxDrawdownPct,
          overfitting_risk: input.overfittingRisk,
          summary: input.summary,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as StrategyEvaluationRunRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listStrategyEvaluationRuns(
    limit = 20,
  ): Promise<DbResult<StrategyEvaluationRunRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("strategy_evaluation_runs")
        .select("*")
        .eq("owner_id", ownerId)
        .order("evaluated_at", { ascending: false })
        .limit(limit);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as StrategyEvaluationRunRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 25. pipeline_event_traces (Phase 8 per-stage traceable processing history)
  // ---------------------------------------------------------------------------
  public async recordPipelineEventTrace(input: {
    idempotencyKey: string;
    walletAddress: string;
    txSignature: string;
    traderId: string | null;
    classification: "BUY" | "SELL" | "PARTIAL_SELL" | "UNKNOWN";
    finalStatus: "COMPLETED_PAPER" | "REJECTED" | "SKIPPED_DUPLICATE" | "HALTED" | "FAILED_OUTAGE";
    failedStage: string | null;
    rejectionReason: string | null;
    stages: unknown[];
    orderId: string | null;
    positionId: string | null;
  }): Promise<DbResult<PipelineEventTraceRow>> {
    assertPaperTradingOnly();
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("pipeline_event_traces")
        .insert({
          owner_id: ownerId,
          execution_mode: "PAPER",
          idempotency_key: input.idempotencyKey,
          wallet_address: input.walletAddress,
          tx_signature: input.txSignature,
          trader_id: input.traderId,
          classification: input.classification,
          final_status: input.finalStatus,
          failed_stage: input.failedStage,
          rejection_reason: input.rejectionReason,
          stages: input.stages,
          order_id: input.orderId,
          position_id: input.positionId,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as PipelineEventTraceRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listPipelineEventTraces(
    limit = 50,
  ): Promise<DbResult<PipelineEventTraceRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("pipeline_event_traces")
        .select("*")
        .eq("owner_id", ownerId)
        .order("processed_at", { ascending: false })
        .limit(limit);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as PipelineEventTraceRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 26. reconciliation_reports (Phase 8 paper-trading consistency checks)
  // ---------------------------------------------------------------------------
  public async recordReconciliationReport(input: {
    status: "CONSISTENT" | "INCONSISTENCIES_DETECTED";
    checkedEventsCount: number;
    checkedSignalsCount: number;
    checkedOrdersCount: number;
    checkedPositionsCount: number;
    inconsistencyCount: number;
    findings: unknown[];
    summary: Record<string, unknown>;
  }): Promise<DbResult<ReconciliationReportRow>> {
    assertPaperTradingOnly();
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("reconciliation_reports")
        .insert({
          owner_id: ownerId,
          execution_mode: "PAPER",
          status: input.status,
          checked_events_count: input.checkedEventsCount,
          checked_signals_count: input.checkedSignalsCount,
          checked_orders_count: input.checkedOrdersCount,
          checked_positions_count: input.checkedPositionsCount,
          inconsistency_count: input.inconsistencyCount,
          findings: input.findings,
          summary: input.summary,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as ReconciliationReportRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  public async listReconciliationReports(
    limit = 20,
  ): Promise<DbResult<ReconciliationReportRow[]>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("reconciliation_reports")
        .select("*")
        .eq("owner_id", ownerId)
        .order("checked_at", { ascending: false })
        .limit(limit);

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: (data ?? []) as ReconciliationReportRow[] };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // 27. sync_coverage_snapshots (Phase 8 per-wallet sync coverage history)
  // ---------------------------------------------------------------------------
  public async recordSyncCoverageSnapshot(input: {
    traderId: string | null;
    walletAddress: string;
    syncState: "SYNCED" | "PARTIAL_HISTORY" | "STALE" | "ERROR" | "NEVER_SYNCED";
    backfillCompleted: boolean;
    lastSyncedAt: string | null;
    lastSignature: string | null;
    totalEventsIngested: number;
    consecutiveFailures: number;
    warnings: string[];
  }): Promise<DbResult<SyncCoverageSnapshotRow>> {
    const ready = this.ensureReady();
    if (!ready.ok) return ready;
    const { client, ownerId } = ready.data;

    try {
      const { data, error } = await client
        .from("sync_coverage_snapshots")
        .insert({
          owner_id: ownerId,
          trader_id: input.traderId,
          wallet_address: input.walletAddress,
          sync_state: input.syncState,
          backfill_completed: input.backfillCompleted,
          last_synced_at: input.lastSyncedAt,
          last_signature: input.lastSignature,
          total_events_ingested: input.totalEventsIngested,
          consecutive_failures: input.consecutiveFailures,
          warnings: input.warnings,
        })
        .select("*")
        .single();

      if (error) return { ok: false, error: classifyDbError(error) };
      return { ok: true, data: data as SyncCoverageSnapshotRow };
    } catch (err) {
      return { ok: false, error: classifyDbError(err) };
    }
  }
}
