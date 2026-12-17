import { assertPaperTradingOnly } from "../../config/runtime";
import type { PaperPosition, RiskSettingsState } from "../../types/domain";
import type {
  BotOrderRow,
  BotPositionRow,
  FaveloDatabaseRepository,
  SystemSettingsRow,
} from "../database";
import {
  estimateSimulatedSlippageBps,
  executePaperOrder,
  simulatePaperExecution,
  type CopyOrderResult,
  type PaperExecutionFill,
} from "../order-execution";
import {
  DEFAULT_PHASE5_RISK_LIMITS,
  DEFAULT_RISK_SETTINGS,
  evaluateOrderRisk,
} from "../risk-management";
import {
  buildEventIdempotencyKey,
  type EventDeduplicator,
  type RawTraderEvent,
} from "../signal-processing";
import type { NormalizedTraderActivityEvent } from "../trader-activity";
import {
  resolveEffectiveTraderLimits,
  type TraderCopyConfig,
} from "../trader-selection";

export interface CopyTradeDecision {
  processed: boolean;
  reason: string;
  orderResult?: CopyOrderResult;
}

/**
 * Legacy Phase 0 Copy-Trading Orchestrator (preserved for backwards compatibility).
 * Pipeline: Deduplicate -> Risk Check -> Paper Execution Guard.
 */
export function processPaperCopySignal(params: {
  event: RawTraderEvent;
  tokenSymbol: string;
  orderSizeSol: number;
  walletBalanceSol: number;
  currentOpenPositions: number;
  dailyRealizedPnlPct: number;
  tokenVerified: boolean;
  scamFlagged: boolean;
  emergencyStopped: boolean;
  riskSettings: RiskSettingsState;
  deduplicator: EventDeduplicator;
}): CopyTradeDecision {
  if (!params.deduplicator.shouldProcess(params.event)) {
    return {
      processed: false,
      reason: "Duplicate event ignored by idempotency guard.",
    };
  }

  if (params.event.side === "BUY") {
    const riskCheck = evaluateOrderRisk(
      {
        orderSizeSol: params.orderSizeSol,
        walletBalanceSol: params.walletBalanceSol,
        currentOpenPositions: params.currentOpenPositions,
        dailyRealizedPnlPct: params.dailyRealizedPnlPct,
        tokenVerified: params.tokenVerified,
        scamFlagged: params.scamFlagged,
      },
      params.riskSettings,
    );

    if (!riskCheck.approved) {
      return {
        processed: false,
        reason: `Blocked by Risk Engine: ${riskCheck.violations.join(" ")}`,
      };
    }
  }

  const idempotencyKey = buildEventIdempotencyKey(params.event);
  const orderResult = executePaperOrder({
    idempotencyKey,
    tokenSymbol: params.tokenSymbol,
    side: params.event.side,
    sizeSol: params.orderSizeSol,
    mode: "PAPER",
    emergencyStopped: params.emergencyStopped,
  });

  return {
    processed: orderResult.accepted,
    reason: orderResult.accepted
      ? `Paper ${params.event.side} simulated (${orderResult.orderId}).`
      : (orderResult.reason ?? "Paper order rejected."),
    orderResult,
  };
}

// =============================================================================
// Phase 5 — Modular Copy-Trading Engine (STRICTLY PAPER TRADING ONLY)
// =============================================================================

export interface MonitoredTraderWallet {
  traderId: string;
  traderName: string;
  walletAddress: string;
  verified: boolean;
  active: boolean;
}

export interface TokenMarketContext {
  referencePriceSol: number;
  priceSource: "ONCHAIN_IMPLIED_ESTIMATE" | "SIMULATED_MARKET_MODEL";
  liquiditySol: number | null;
  verified: boolean;
  scamFlagged: boolean;
  tokenName?: string;
}

export interface ProviderHealthState {
  solanaRpcHealthy: boolean;
  marketDataHealthy: boolean;
  outageReason?: string | null;
}

export interface ManagedPaperPosition {
  id: string;
  executionMode: "PAPER";
  isSimulated: true;
  sourceTraderId: string | null;
  sourceTraderName: string;
  sourceWalletAddress: string;
  sourceTxSignature: string;
  tokenMint: string;
  tokenSymbol: string;
  tokenName: string;
  entryPriceSol: number;
  currentPriceSol: number;
  exitPriceSol: number | null;
  initialSizeSol: number;
  sizeSol: number;
  initialTokenQuantity: number;
  tokenQuantity: number;
  feesPaidSol: number;
  avgSlippageBps: number;
  realizedPnlSol: number;
  unrealizedPnlSol: number;
  partialExitCount: number;
  status: "open" | "closed";
  closeReason:
    | "copied_sell"
    | "copied_partial_sell"
    | "manual_paper_exit"
    | "emergency_paper_exit"
    | "stop_loss"
    | "take_profit"
    | null;
  openedAt: string;
  closedAt: string | null;
}

export type CopyActionOutcome =
  | "EXECUTED_PAPER_BUY"
  | "EXECUTED_PAPER_SELL"
  | "EXECUTED_PAPER_PARTIAL_SELL"
  | "EXECUTED_EMERGENCY_PAPER_EXIT"
  | "SKIPPED_DUPLICATE"
  | "SKIPPED_UNMONITORED_WALLET"
  | "REJECTED_UNVERIFIED_OR_UNKNOWN"
  | "HALTED_BY_STOP"
  | "PAUSED_PROVIDER_OUTAGE"
  | "REJECTED_RISK"
  | "REJECTED_SLIPPAGE"
  | "REJECTED_NO_OPEN_POSITION"
  | "REJECTED_DISABLED";

export interface CopyEngineActionRecord {
  id: string;
  timestamp: string;
  idempotencyKey: string;
  outcome: CopyActionOutcome;
  sourceWalletAddress: string | null;
  sourceTxSignature: string | null;
  sourceTraderName: string | null;
  tokenMint: string | null;
  tokenSymbol: string | null;
  reason: string;
  isSimulated: true;
  fill?: PaperExecutionFill;
  positionId?: string;
  violations?: string[];
}

export interface CopyEngineStatusSnapshot {
  tradingMode: "PAPER_ONLY";
  liveTradingEnabled: false;
  autoTradingEnabled: false;
  emergencyStopped: boolean;
  emergencyPaperExitEnabled: boolean;
  providersHealthy: boolean;
  providerOutageReason: string | null;
  pausedByProviderOutage: boolean;
  monitoredWalletsCount: number;
  openPositionsCount: number;
  closedPositionsCount: number;
  availableCapitalSol: number;
  startingCapitalSol: number;
  realizedPnlSol: number;
  unrealizedPnlSol: number;
  dailyRealizedPnlSol: number;
  dailyRealizedPnlPct: number;
  processedActionsCount: number;
}

export type CopyTradingPersistencePort = Pick<
  FaveloDatabaseRepository,
  | "openPaperPosition"
  | "updatePaperPositionPartialExit"
  | "closePaperPosition"
  | "recordPaperOrder"
  | "recordWalletBalance"
  | "appendExecutionLog"
  | "saveSystemSettings"
>;

export interface CopyTradingEngineConfig {
  startingCapitalSol?: number;
  riskSettings?: RiskSettingsState;
  emergencyStopped?: boolean;
  minEventConfidence?: number;
  requireFinalized?: boolean;
  persistence?: CopyTradingPersistencePort | null;
  marketContextResolver?: (event: NormalizedTraderActivityEvent) => TokenMarketContext | null;
  nowFn?: () => number;
}

export function buildCopyActionIdempotencyKey(
  walletAddress: string,
  txSignature: string,
): string {
  return `paper_copy:${walletAddress.trim()}:${txSignature.trim()}`;
}

function deriveImpliedPriceFromEvent(event: NormalizedTraderActivityEvent): number | null {
  if (
    typeof event.solAmount === "number" &&
    event.solAmount > 0 &&
    typeof event.tokenAmount === "number" &&
    event.tokenAmount > 0
  ) {
    return Number((event.solAmount / event.tokenAmount).toFixed(10));
  }
  return null;
}

function computeUnrealizedPnlSol(pos: ManagedPaperPosition): number {
  if (pos.status !== "open" || pos.tokenQuantity <= 0 || pos.entryPriceSol <= 0) return 0;
  const markValueSol = pos.tokenQuantity * pos.currentPriceSol;
  return Number((markValueSol - pos.sizeSol).toFixed(9));
}

export function mapManagedPositionToUi(
  pos: ManagedPaperPosition,
  index: number,
): PaperPosition {
  const effectivePrice = pos.status === "closed" && pos.exitPriceSol ? pos.exitPriceSol : pos.currentPriceSol;
  const pnlPct =
    pos.entryPriceSol > 0
      ? ((effectivePrice - pos.entryPriceSol) / pos.entryPriceSol) * 100
      : 0;
  return {
    id: pos.id,
    rank: index + 1,
    tokenName: pos.tokenName,
    symbol: pos.tokenSymbol,
    emoji: "🪙",
    tokenMint: pos.tokenMint,
    entryPrice: pos.entryPriceSol,
    currentPrice: pos.currentPriceSol,
    exitPrice: pos.exitPriceSol,
    pnlPct: Number(pnlPct.toFixed(2)),
    realizedPnlSol: pos.realizedPnlSol,
    unrealizedPnlSol: pos.unrealizedPnlSol,
    sizeSol: pos.sizeSol,
    initialSizeSol: pos.initialSizeSol,
    tokenQuantity: pos.tokenQuantity,
    feesPaidSol: pos.feesPaidSol,
    partialExitCount: pos.partialExitCount,
    sourceTraderName: pos.sourceTraderName,
    sourceWalletAddress: pos.sourceWalletAddress,
    sourceTxSignature: pos.sourceTxSignature,
    closeReason: pos.closeReason,
    positionState: pos.status,
    status: pnlPct >= 0 ? "Profit" : "Loss",
    openedAt: pos.openedAt,
    closedAt: pos.closedAt,
    isSimulated: true,
    isDemo: false,
  };
}

/**
 * Modular Phase 5 Copy-Trading Engine (PAPER TRADING ONLY).
 *
 * Consumes verified `BUY`, `SELL`, and `PARTIAL_SELL` events from the Phase 4
 * on-chain activity pipeline, matches monitored wallets, enforces Risk Management,
 * executes realistic simulated paper fills, tracks open & closed positions,
 * enforces DB-backed per-wallet idempotency, recovers safely after restarts,
 * and respects persisted STOP + configurable emergency paper-exit controls.
 */
export class CopyTradingEngine {
  private readonly startingCapitalSol: number;
  private availableCapitalSol: number;
  private realizedPnlSol = 0;
  private dailyRealizedPnlSol = 0;
  private dailyResetDateUtc: string;
  private riskSettings: RiskSettingsState;
  private traderCopyConfigs = new Map<string, TraderCopyConfig>();
  private emergencyStopped: boolean;
  private readonly minEventConfidence: number;
  private readonly requireFinalized: boolean;
  private persistence: CopyTradingPersistencePort | null;
  private marketContextResolver: (
    event: NormalizedTraderActivityEvent,
  ) => TokenMarketContext | null;
  private readonly nowFn: () => number;

  private providerHealth: ProviderHealthState = {
    solanaRpcHealthy: true,
    marketDataHealthy: true,
    outageReason: null,
  };

  private readonly monitoredWallets = new Map<string, MonitoredTraderWallet>();
  private readonly positions = new Map<string, ManagedPaperPosition>();
  private readonly processedActionKeys = new Set<string>();
  private readonly auditTrail: CopyEngineActionRecord[] = [];
  private seq = 0;

  constructor(config: CopyTradingEngineConfig = {}) {
    assertPaperTradingOnly();
    this.startingCapitalSol = Math.max(0.01, config.startingCapitalSol ?? 25.0);
    this.availableCapitalSol = this.startingCapitalSol;
    this.riskSettings = { ...DEFAULT_RISK_SETTINGS, ...(config.riskSettings ?? {}) };
    this.emergencyStopped = config.emergencyStopped ?? false;
    this.minEventConfidence = config.minEventConfidence ?? 0.6;
    this.requireFinalized = config.requireFinalized ?? true;
    this.persistence = config.persistence ?? null;
    this.nowFn = config.nowFn ?? (() => Date.now());
    this.dailyResetDateUtc = new Date(this.nowFn()).toISOString().slice(0, 10);
    this.marketContextResolver =
      config.marketContextResolver ?? ((ev) => this.defaultMarketContext(ev));
  }

  private defaultMarketContext(event: NormalizedTraderActivityEvent): TokenMarketContext | null {
    const impliedPrice = deriveImpliedPriceFromEvent(event);
    if (!impliedPrice || impliedPrice <= 0) {
      return null;
    }
    const meta = event.providerMetadata ?? {};
    const rawLiquidity = meta["liquiditySol"];
    const liquiditySol =
      typeof rawLiquidity === "number" && Number.isFinite(rawLiquidity) ? rawLiquidity : null;
    const verified = meta["tokenVerified"] !== false;
    const scamFlagged = meta["scamFlagged"] === true;
    const tokenName =
      typeof meta["tokenName"] === "string" && meta["tokenName"].trim().length > 0
        ? meta["tokenName"].trim()
        : (event.tokenSymbol ?? event.tokenMint?.slice(0, 8) ?? "Token");

    return {
      referencePriceSol: impliedPrice,
      priceSource: "ONCHAIN_IMPLIED_ESTIMATE",
      liquiditySol,
      verified,
      scamFlagged,
      tokenName,
    };
  }

  private maybeResetDailyPnl(): void {
    const today = new Date(this.nowFn()).toISOString().slice(0, 10);
    if (today !== this.dailyResetDateUtc) {
      this.dailyResetDateUtc = today;
      this.dailyRealizedPnlSol = 0;
    }
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.nowFn()}_${this.seq}`;
  }

  public setPersistence(persistence: CopyTradingPersistencePort | null): void {
    this.persistence = persistence;
  }

  public setRiskSettings(next: RiskSettingsState): void {
    this.riskSettings = { ...DEFAULT_RISK_SETTINGS, ...next };
  }

  public getRiskSettings(): RiskSettingsState {
    return { ...this.riskSettings };
  }

  public setProviderHealth(health: ProviderHealthState): void {
    this.providerHealth = {
      solanaRpcHealthy: health.solanaRpcHealthy,
      marketDataHealthy: health.marketDataHealthy,
      outageReason: health.outageReason ?? null,
    };
  }

  public getProviderHealth(): ProviderHealthState {
    return { ...this.providerHealth };
  }

  public setEmergencyStop(active: boolean): void {
    this.emergencyStopped = active;
  }

  public isEmergencyStopped(): boolean {
    return this.emergencyStopped;
  }

  public setMonitoredWallets(wallets: MonitoredTraderWallet[]): void {
    this.monitoredWallets.clear();
    for (const w of wallets) {
      if (w.walletAddress.trim().length > 0) {
        this.monitoredWallets.set(w.walletAddress.trim(), { ...w });
      }
    }
  }

  /**
   * Phase 7: Registers per-trader copy configurations (always clamped by global risk limits).
   */
  public setTraderCopyConfigs(configs: TraderCopyConfig[]): void {
    this.traderCopyConfigs.clear();
    for (const cfg of configs) {
      this.traderCopyConfigs.set(cfg.traderId, cfg);
    }
  }

  public registerMonitoredWallet(wallet: MonitoredTraderWallet): void {
    if (wallet.walletAddress.trim().length > 0) {
      this.monitoredWallets.set(wallet.walletAddress.trim(), { ...wallet });
    }
  }

  public getOpenPositions(): ManagedPaperPosition[] {
    return Array.from(this.positions.values())
      .filter((p) => p.status === "open")
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  }

  public getClosedPositions(): ManagedPaperPosition[] {
    return Array.from(this.positions.values())
      .filter((p) => p.status === "closed")
      .sort((a, b) => (b.closedAt ?? b.openedAt).localeCompare(a.closedAt ?? a.openedAt));
  }

  public getAllPositions(): ManagedPaperPosition[] {
    return Array.from(this.positions.values());
  }

  public getAuditTrail(): CopyEngineActionRecord[] {
    return [...this.auditTrail];
  }

  public getStatus(): CopyEngineStatusSnapshot {
    this.maybeResetDailyPnl();
    const open = this.getOpenPositions();
    const closed = this.getClosedPositions();
    const unrealizedPnlSol = open.reduce((sum, p) => sum + p.unrealizedPnlSol, 0);
    const providersHealthy =
      this.providerHealth.solanaRpcHealthy && this.providerHealth.marketDataHealthy;
    const pauseOnOutage =
      this.riskSettings.pauseOnProviderOutage ?? DEFAULT_PHASE5_RISK_LIMITS.pauseOnProviderOutage;
    const dailyRealizedPnlPct =
      this.startingCapitalSol > 0
        ? (this.dailyRealizedPnlSol / this.startingCapitalSol) * 100
        : 0;

    return {
      tradingMode: "PAPER_ONLY",
      liveTradingEnabled: false,
      autoTradingEnabled: false,
      emergencyStopped: this.emergencyStopped,
      emergencyPaperExitEnabled:
        this.riskSettings.emergencyPaperExitEnabled ??
        DEFAULT_PHASE5_RISK_LIMITS.emergencyPaperExitEnabled,
      providersHealthy,
      providerOutageReason: this.providerHealth.outageReason ?? null,
      pausedByProviderOutage: pauseOnOutage && !providersHealthy,
      monitoredWalletsCount: this.monitoredWallets.size,
      openPositionsCount: open.length,
      closedPositionsCount: closed.length,
      availableCapitalSol: Number(this.availableCapitalSol.toFixed(9)),
      startingCapitalSol: this.startingCapitalSol,
      realizedPnlSol: Number(this.realizedPnlSol.toFixed(9)),
      unrealizedPnlSol: Number(unrealizedPnlSol.toFixed(9)),
      dailyRealizedPnlSol: Number(this.dailyRealizedPnlSol.toFixed(9)),
      dailyRealizedPnlPct: Number(dailyRealizedPnlPct.toFixed(2)),
      processedActionsCount: this.processedActionKeys.size,
    };
  }

  /**
   * Restores open & closed paper positions, processed `(wallet, txSignature)` idempotency
   * keys, capital/PnL state, and persisted `emergencyStopActive` after a restart.
   * CRITICAL: Never silently clears STOP if `systemSettings.emergency_stop_active === true`.
   */
  public hydrateFromPersistence(snapshot: {
    openPositions: BotPositionRow[];
    closedPositions?: BotPositionRow[];
    orders?: BotOrderRow[];
    systemSettings?: SystemSettingsRow | null;
    availableCapitalSol?: number;
    realizedPnlSol?: number;
    dailyRealizedPnlSol?: number;
  }): { restoredOpen: number; restoredClosed: number; restoredIdempotencyKeys: number } {
    assertPaperTradingOnly();
    this.positions.clear();
    this.processedActionKeys.clear();

    const allRows = [...snapshot.openPositions, ...(snapshot.closedPositions ?? [])];
    for (const row of allRows) {
      const entryPrice = Number(row.entry_price_sol);
      const currentPrice = Number(row.current_price_sol);
      const sizeSol = Number(row.size_sol);
      const initialSizeSol = Number(row.initial_size_sol ?? row.size_sol);
      const tokenQty =
        typeof row.token_quantity === "number" && row.token_quantity > 0
          ? Number(row.token_quantity)
          : entryPrice > 0 && row.status === "open"
            ? Number((sizeSol / entryPrice).toFixed(9))
            : 0;
      const initialTokenQty =
        typeof row.initial_token_quantity === "number" && row.initial_token_quantity > 0
          ? Number(row.initial_token_quantity)
          : tokenQty;

      const managed: ManagedPaperPosition = {
        id: row.id,
        executionMode: "PAPER",
        isSimulated: true,
        sourceTraderId: row.source_trader_id ?? null,
        sourceTraderName: row.source_trader_name ?? "Tracked Trader",
        sourceWalletAddress: row.source_wallet_address ?? "",
        sourceTxSignature: row.source_tx_signature ?? "",
        tokenMint: row.token_mint,
        tokenSymbol: row.token_symbol,
        tokenName: row.token_name,
        entryPriceSol: entryPrice,
        currentPriceSol: currentPrice,
        exitPriceSol: row.exit_price_sol !== undefined && row.exit_price_sol !== null
          ? Number(row.exit_price_sol)
          : null,
        initialSizeSol,
        sizeSol,
        initialTokenQuantity: initialTokenQty,
        tokenQuantity: tokenQty,
        feesPaidSol: Number(row.fees_paid_sol ?? 0),
        avgSlippageBps: Number(row.avg_slippage_bps ?? 0),
        realizedPnlSol: Number(row.realized_pnl_sol ?? 0),
        unrealizedPnlSol: 0,
        partialExitCount: Number(row.partial_exit_count ?? 0),
        status: row.status,
        closeReason: row.close_reason ?? null,
        openedAt: row.opened_at,
        closedAt: row.closed_at,
      };
      managed.unrealizedPnlSol = computeUnrealizedPnlSol(managed);
      this.positions.set(managed.id, managed);

      if (managed.sourceWalletAddress && managed.sourceTxSignature) {
        this.processedActionKeys.add(
          buildCopyActionIdempotencyKey(managed.sourceWalletAddress, managed.sourceTxSignature),
        );
      }
    }

    for (const ord of snapshot.orders ?? []) {
      if (ord.idempotency_key) {
        this.processedActionKeys.add(ord.idempotency_key);
      }
      if (ord.source_wallet_address && ord.source_tx_signature) {
        this.processedActionKeys.add(
          buildCopyActionIdempotencyKey(ord.source_wallet_address, ord.source_tx_signature),
        );
      }
    }

    // Restore persisted STOP state — never silently resume if previously stopped!
    if (snapshot.systemSettings) {
      this.emergencyStopped = Boolean(snapshot.systemSettings.emergency_stop_active);
    }
    if (typeof snapshot.availableCapitalSol === "number" && Number.isFinite(snapshot.availableCapitalSol)) {
      this.availableCapitalSol = Math.max(0, snapshot.availableCapitalSol);
    }
    if (typeof snapshot.realizedPnlSol === "number" && Number.isFinite(snapshot.realizedPnlSol)) {
      this.realizedPnlSol = snapshot.realizedPnlSol;
    }
    if (typeof snapshot.dailyRealizedPnlSol === "number" && Number.isFinite(snapshot.dailyRealizedPnlSol)) {
      this.dailyRealizedPnlSol = snapshot.dailyRealizedPnlSol;
    }

    return {
      restoredOpen: this.getOpenPositions().length,
      restoredClosed: this.getClosedPositions().length,
      restoredIdempotencyKeys: this.processedActionKeys.size,
    };
  }

  /**
   * Computes total currently open paper SOL exposure attributed to a copied trader/wallet.
   */
  public getTraderExposureSol(walletAddress: string, traderId?: string | null): number {
    let total = 0;
    for (const pos of this.positions.values()) {
      if (pos.status !== "open") continue;
      if (
        pos.sourceWalletAddress === walletAddress ||
        (traderId && pos.sourceTraderId === traderId)
      ) {
        total += pos.sizeSol;
      }
    }
    return Number(total.toFixed(9));
  }

  /**
   * Finds an open paper position for a given monitored wallet & token mint.
   */
  public findOpenPosition(walletAddress: string, tokenMint: string): ManagedPaperPosition | null {
    for (const pos of this.positions.values()) {
      if (
        pos.status === "open" &&
        pos.sourceWalletAddress === walletAddress &&
        pos.tokenMint === tokenMint
      ) {
        return pos;
      }
    }
    return null;
  }

  /**
   * Checks whether any open paper position already exists for this token mint
   * (used to prevent automatic averaging down).
   */
  private hasAnyOpenPositionForToken(tokenMint: string): boolean {
    for (const pos of this.positions.values()) {
      if (pos.status === "open" && pos.tokenMint === tokenMint) {
        return true;
      }
    }
    return false;
  }

  private recordAudit(record: CopyEngineActionRecord): CopyEngineActionRecord {
    this.auditTrail.unshift(record);
    if (this.auditTrail.length > 200) {
      this.auditTrail.length = 200;
    }
    return record;
  }

  private async logToPersistence(
    level: "INFO" | "WARN" | "ERROR" | "GUARD",
    message: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    if (!this.persistence) return;
    await this.persistence.appendExecutionLog({
      level,
      moduleName: "copy-trading-engine",
      message,
      metadata: { ...metadata, executionMode: "PAPER", isSimulated: true },
    });
  }

  /**
   * Processes a batch of normalized on-chain activity events sequentially,
   * preserving chronological order and idempotency guarantees.
   */
  public async processEvents(
    events: NormalizedTraderActivityEvent[],
  ): Promise<CopyEngineActionRecord[]> {
    const ordered = [...events].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
    const results: CopyEngineActionRecord[] = [];
    for (const ev of ordered) {
      results.push(await this.processEvent(ev));
    }
    return results;
  }

  /**
   * Processes a single `NormalizedTraderActivityEvent` from the Phase 4 pipeline.
   */
  public async processEvent(
    event: NormalizedTraderActivityEvent,
  ): Promise<CopyEngineActionRecord> {
    assertPaperTradingOnly();
    this.maybeResetDailyPnl();

    const nowIso = new Date(this.nowFn()).toISOString();
    const walletAddress = event.walletAddress?.trim() ?? "";
    const txSignature = event.txSignature?.trim() ?? "";
    const idempotencyKey =
      walletAddress && txSignature
        ? buildCopyActionIdempotencyKey(walletAddress, txSignature)
        : this.nextId("invalid");

    // 1. Strict verification: NEVER treat UNKNOWN or unverified events as executable signals
    if (
      event.classification === "UNKNOWN" ||
      (event.classification !== "BUY" &&
        event.classification !== "SELL" &&
        event.classification !== "PARTIAL_SELL")
    ) {
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "REJECTED_UNVERIFIED_OR_UNKNOWN",
        sourceWalletAddress: walletAddress || null,
        sourceTxSignature: txSignature || null,
        sourceTraderName: null,
        tokenMint: event.tokenMint,
        tokenSymbol: event.tokenSymbol,
        reason: "Ignored: UNKNOWN classification is never an executable copy signal.",
        isSimulated: true,
      });
    }

    if (!walletAddress || !txSignature || !event.tokenMint) {
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "REJECTED_UNVERIFIED_OR_UNKNOWN",
        sourceWalletAddress: walletAddress || null,
        sourceTxSignature: txSignature || null,
        sourceTraderName: null,
        tokenMint: event.tokenMint,
        tokenSymbol: event.tokenSymbol,
        reason: "Ignored: missing walletAddress, txSignature, or tokenMint.",
        isSimulated: true,
      });
    }

    if (this.requireFinalized && event.finality !== "finalized") {
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "REJECTED_UNVERIFIED_OR_UNKNOWN",
        sourceWalletAddress: walletAddress,
        sourceTxSignature: txSignature,
        sourceTraderName: null,
        tokenMint: event.tokenMint,
        tokenSymbol: event.tokenSymbol,
        reason: `Ignored: event finality is '${event.finality}' (finalized required).`,
        isSimulated: true,
      });
    }

    if (event.confidence < this.minEventConfidence) {
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "REJECTED_UNVERIFIED_OR_UNKNOWN",
        sourceWalletAddress: walletAddress,
        sourceTxSignature: txSignature,
        sourceTraderName: null,
        tokenMint: event.tokenMint,
        tokenSymbol: event.tokenSymbol,
        reason: `Ignored: event confidence (${event.confidence.toFixed(2)}) below minimum (${this.minEventConfidence.toFixed(2)}).`,
        isSimulated: true,
      });
    }

    // 2. Match to monitored trader wallet
    const monitored = this.monitoredWallets.get(walletAddress);
    if (!monitored || !monitored.active) {
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "SKIPPED_UNMONITORED_WALLET",
        sourceWalletAddress: walletAddress,
        sourceTxSignature: txSignature,
        sourceTraderName: monitored?.traderName ?? null,
        tokenMint: event.tokenMint,
        tokenSymbol: event.tokenSymbol,
        reason: "Skipped: wallet is not actively monitored for copy-trading.",
        isSimulated: true,
      });
    }

    if (!monitored.verified) {
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "REJECTED_UNVERIFIED_OR_UNKNOWN",
        sourceWalletAddress: walletAddress,
        sourceTxSignature: txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint: event.tokenMint,
        tokenSymbol: event.tokenSymbol,
        reason: "Rejected: monitored wallet association is not verified.",
        isSimulated: true,
      });
    }

    // 3. Duplicate protection: max one copy action per source tx per monitored wallet
    if (this.processedActionKeys.has(idempotencyKey)) {
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "SKIPPED_DUPLICATE",
        sourceWalletAddress: walletAddress,
        sourceTxSignature: txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint: event.tokenMint,
        tokenSymbol: event.tokenSymbol,
        reason: "Duplicate source transaction ignored for this monitored wallet (idempotent).",
        isSimulated: true,
      });
    }

    if (event.classification === "BUY") {
      return this.handlePaperBuy(event, monitored, idempotencyKey, nowIso);
    }

    return this.handlePaperSellOrPartial(event, monitored, idempotencyKey, nowIso);
  }

  private async handlePaperBuy(
    event: NormalizedTraderActivityEvent,
    monitored: MonitoredTraderWallet,
    idempotencyKey: string,
    nowIso: string,
  ): Promise<CopyEngineActionRecord> {
    const tokenMint = event.tokenMint!;
    const tokenSymbol = event.tokenSymbol ?? tokenMint.slice(0, 6).toUpperCase();

    // STOP control: immediately prevent all new paper entries
    if (this.emergencyStopped) {
      const reason = "Emergency STOP is active: new paper BUY entry halted.";
      await this.logToPersistence("GUARD", reason, {
        walletAddress: monitored.walletAddress,
        txSignature: event.txSignature,
        tokenMint,
      });
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "HALTED_BY_STOP",
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint,
        tokenSymbol,
        reason,
        isSimulated: true,
      });
    }

    // Resolve market context & sizing
    const market = this.marketContextResolver(event);
    const providersHealthy =
      this.providerHealth.solanaRpcHealthy && this.providerHealth.marketDataHealthy;
    const pauseOnOutage =
      this.riskSettings.pauseOnProviderOutage ?? DEFAULT_PHASE5_RISK_LIMITS.pauseOnProviderOutage;

    if (pauseOnOutage && !providersHealthy) {
      const reason = this.providerHealth.outageReason
        ? `New paper BUY paused (provider outage): ${this.providerHealth.outageReason}`
        : "New paper BUY paused: critical Solana RPC or market data provider unavailable.";
      await this.logToPersistence("WARN", reason, {
        walletAddress: monitored.walletAddress,
        txSignature: event.txSignature,
        tokenMint,
      });
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "PAUSED_PROVIDER_OUTAGE",
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint,
        tokenSymbol,
        reason,
        isSimulated: true,
      });
    }

    if (!market || market.referencePriceSol <= 0) {
      const reason = "New paper BUY paused: missing verified reference price / market context.";
      await this.logToPersistence("WARN", reason, {
        walletAddress: monitored.walletAddress,
        txSignature: event.txSignature,
        tokenMint,
      });
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "PAUSED_PROVIDER_OUTAGE",
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint,
        tokenSymbol,
        reason,
        isSimulated: true,
      });
    }

    // Phase 7: Per-trader copy configuration & global limit clamping
    const traderCfg = this.traderCopyConfigs.get(monitored.traderId);
    const effectiveLimits = traderCfg
      ? resolveEffectiveTraderLimits(traderCfg, this.riskSettings)
      : null;

    if (effectiveLimits && !effectiveLimits.canCopy) {
      const reason = `Paper BUY blocked for ${monitored.traderName}: ${effectiveLimits.blockReason}`;
      await this.logToPersistence("GUARD", reason, {
        walletAddress: monitored.walletAddress,
        txSignature: event.txSignature,
        tokenMint,
      });
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "REJECTED_RISK",
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint,
        tokenSymbol,
        reason,
        isSimulated: true,
      });
    }

    if (effectiveLimits) {
      const traderOpenCount = this.getOpenPositions().filter(
        (p) =>
          p.sourceTraderId === monitored.traderId ||
          p.sourceWalletAddress === monitored.walletAddress,
      ).length;
      if (traderOpenCount >= effectiveLimits.effectiveMaxOpenPositions) {
        const reason = `Paper BUY rejected: ${monitored.traderName} already has ${traderOpenCount}/${effectiveLimits.effectiveMaxOpenPositions} open paper positions.`;
        await this.logToPersistence("GUARD", reason, {
          walletAddress: monitored.walletAddress,
          txSignature: event.txSignature,
          tokenMint,
        });
        return this.recordAudit({
          id: this.nextId("act"),
          timestamp: nowIso,
          idempotencyKey,
          outcome: "REJECTED_RISK",
          sourceWalletAddress: monitored.walletAddress,
          sourceTxSignature: event.txSignature,
          sourceTraderName: monitored.traderName,
          tokenMint,
          tokenSymbol,
          reason,
          isSimulated: true,
        });
      }
    }

    const totalPortfolioSol = this.computeTotalPortfolioSol();
    const effectiveRiskSettings: RiskSettingsState = effectiveLimits
      ? {
          ...this.riskSettings,
          riskPerTradePct: effectiveLimits.effectiveRiskPerTradePct,
          maxExposurePerTraderPct: effectiveLimits.effectiveMaxExposurePct,
          maxSlippageBps: effectiveLimits.effectiveMaxSlippageBps,
          minLiquiditySol: effectiveLimits.effectiveMinLiquiditySol,
        }
      : this.riskSettings;

    const scaledRiskPct = effectiveLimits
      ? Math.min(
          effectiveLimits.effectiveRiskPerTradePct * effectiveLimits.effectivePositionSizeMultiplier,
          this.riskSettings.maxPositionSizePct,
        )
      : this.riskSettings.riskPerTradePct;

    const desiredSizeSol = Number(
      Math.min(
        this.availableCapitalSol,
        (totalPortfolioSol * scaledRiskPct) / 100,
      ).toFixed(9),
    );

    const estimatedSlippageBps =
      market.liquiditySol !== null
        ? estimateSimulatedSlippageBps(desiredSizeSol, market.liquiditySol)
        : null;

    const dailyRealizedPnlPct =
      this.startingCapitalSol > 0
        ? (this.dailyRealizedPnlSol / this.startingCapitalSol) * 100
        : 0;

    const riskEval = evaluateOrderRisk(
      {
        orderSizeSol: desiredSizeSol,
        walletBalanceSol: totalPortfolioSol,
        currentOpenPositions: this.getOpenPositions().length,
        dailyRealizedPnlPct,
        tokenVerified: market.verified,
        scamFlagged: market.scamFlagged,
        currentTraderExposureSol: this.getTraderExposureSol(
          monitored.walletAddress,
          monitored.traderId,
        ),
        tokenLiquiditySol: market.liquiditySol,
        estimatedSlippageBps,
        existingOpenPositionForToken: this.hasAnyOpenPositionForToken(tokenMint),
        providersHealthy,
        providerOutageReason: this.providerHealth.outageReason,
      },
      effectiveRiskSettings,
    );

    if (!riskEval.approved) {
      const isSlippageOnly =
        riskEval.violations.length === 1 &&
        riskEval.violations[0]!.toLowerCase().includes("slippage");
      const outcome: CopyActionOutcome = riskEval.pausedByProviderOutage
        ? "PAUSED_PROVIDER_OUTAGE"
        : isSlippageOnly
          ? "REJECTED_SLIPPAGE"
          : "REJECTED_RISK";
      const reason = `Paper BUY rejected: ${riskEval.violations.join(" ")}`;
      await this.logToPersistence("GUARD", reason, {
        walletAddress: monitored.walletAddress,
        txSignature: event.txSignature,
        tokenMint,
        violations: riskEval.violations,
      });
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome,
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint,
        tokenSymbol,
        reason,
        violations: riskEval.violations,
        isSimulated: true,
      });
    }

    const maxSlippageBps =
      this.riskSettings.maxSlippageBps ?? DEFAULT_PHASE5_RISK_LIMITS.maxSlippageBps;
    const execRes = simulatePaperExecution({
      idempotencyKey,
      actionType: "BUY",
      side: "BUY",
      tokenMint,
      tokenSymbol,
      mode: "PAPER",
      emergencyStopped: this.emergencyStopped,
      referencePriceSol: market.referencePriceSol,
      priceSource: market.priceSource,
      sizeSol: desiredSizeSol,
      poolLiquiditySol: market.liquiditySol ?? 0,
      maxSlippageBps,
    });

    if (!execRes.accepted || !execRes.fill) {
      const reason = execRes.reason ?? "Simulated paper BUY rejected.";
      await this.logToPersistence("GUARD", reason, {
        walletAddress: monitored.walletAddress,
        txSignature: event.txSignature,
        tokenMint,
      });
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: reason.toLowerCase().includes("slippage") ? "REJECTED_SLIPPAGE" : "REJECTED_RISK",
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint,
        tokenSymbol,
        reason,
        isSimulated: true,
      });
    }

    const fill = execRes.fill;
    let positionId = this.nextId("paper_pos");

    // DB-backed idempotency & position persistence
    if (this.persistence) {
      const posRes = await this.persistence.openPaperPosition({
        tokenMint,
        tokenSymbol,
        tokenName: market.tokenName ?? tokenSymbol,
        entryPriceSol: fill.executedPriceSol,
        sizeSol: fill.grossSol,
        emergencyStopped: this.emergencyStopped,
        sourceTraderId: monitored.traderId,
        sourceTraderName: monitored.traderName,
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        tokenQuantity: fill.tokenQuantity,
        feesPaidSol: fill.totalFeeSol,
        avgSlippageBps: fill.slippageBps,
      });

      if (!posRes.ok) {
        if (posRes.error.code === "DUPLICATE") {
          this.processedActionKeys.add(idempotencyKey);
          return this.recordAudit({
            id: this.nextId("act"),
            timestamp: nowIso,
            idempotencyKey,
            outcome: "SKIPPED_DUPLICATE",
            sourceWalletAddress: monitored.walletAddress,
            sourceTxSignature: event.txSignature,
            sourceTraderName: monitored.traderName,
            tokenMint,
            tokenSymbol,
            reason: "DB idempotency guard prevented duplicate paper position.",
            isSimulated: true,
          });
        }
        return this.recordAudit({
          id: this.nextId("act"),
          timestamp: nowIso,
          idempotencyKey,
          outcome: "REJECTED_RISK",
          sourceWalletAddress: monitored.walletAddress,
          sourceTxSignature: event.txSignature,
          sourceTraderName: monitored.traderName,
          tokenMint,
          tokenSymbol,
          reason: `Failed to persist paper position: ${posRes.error.message}`,
          isSimulated: true,
        });
      }

      positionId = posRes.data.id;

      const ordRes = await this.persistence.recordPaperOrder({
        idempotencyKey,
        mode: "PAPER",
        side: "BUY",
        tokenMint,
        tokenSymbol,
        requestedSol: fill.grossSol,
        executedPriceSol: fill.executedPriceSol,
        emergencyStopped: this.emergencyStopped,
        positionId,
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        actionType: "BUY",
        tokenQuantity: fill.tokenQuantity,
        referencePriceSol: fill.referencePriceSol,
        slippageBps: fill.slippageBps,
        feeSol: fill.totalFeeSol,
        realizedPnlSol: 0,
      });
      if (ordRes.ok && ordRes.duplicate) {
        this.processedActionKeys.add(idempotencyKey);
        return this.recordAudit({
          id: this.nextId("act"),
          timestamp: nowIso,
          idempotencyKey,
          outcome: "SKIPPED_DUPLICATE",
          sourceWalletAddress: monitored.walletAddress,
          sourceTxSignature: event.txSignature,
          sourceTraderName: monitored.traderName,
          tokenMint,
          tokenSymbol,
          reason: "DB idempotency guard prevented duplicate paper BUY order.",
          isSimulated: true,
        });
      }
    }

    const managed: ManagedPaperPosition = {
      id: positionId,
      executionMode: "PAPER",
      isSimulated: true,
      sourceTraderId: monitored.traderId,
      sourceTraderName: monitored.traderName,
      sourceWalletAddress: monitored.walletAddress,
      sourceTxSignature: event.txSignature,
      tokenMint,
      tokenSymbol,
      tokenName: market.tokenName ?? tokenSymbol,
      entryPriceSol: fill.executedPriceSol,
      currentPriceSol: fill.executedPriceSol,
      exitPriceSol: null,
      initialSizeSol: fill.grossSol,
      sizeSol: fill.grossSol,
      initialTokenQuantity: fill.tokenQuantity,
      tokenQuantity: fill.tokenQuantity,
      feesPaidSol: fill.totalFeeSol,
      avgSlippageBps: fill.slippageBps,
      realizedPnlSol: 0,
      unrealizedPnlSol: 0,
      partialExitCount: 0,
      status: "open",
      closeReason: null,
      openedAt: nowIso,
      closedAt: null,
    };

    this.positions.set(positionId, managed);
    this.availableCapitalSol = Math.max(0, Number((this.availableCapitalSol - fill.netSol).toFixed(9)));
    this.processedActionKeys.add(idempotencyKey);

    const summary = `PAPER BUY ${tokenSymbol}: ${fill.grossSol.toFixed(3)} SOL @ ${fill.executedPriceSol.toFixed(6)} SOL (slip ${fill.slippageBps}bps, fee ${fill.totalFeeSol.toFixed(5)} SOL, copied ${monitored.traderName}).`;
    await this.logToPersistence("INFO", summary, {
      positionId,
      orderId: fill.orderId,
      sourceWallet: monitored.walletAddress,
      sourceTx: event.txSignature,
    });
    await this.persistBalanceSnapshot();

    return this.recordAudit({
      id: this.nextId("act"),
      timestamp: nowIso,
      idempotencyKey,
      outcome: "EXECUTED_PAPER_BUY",
      sourceWalletAddress: monitored.walletAddress,
      sourceTxSignature: event.txSignature,
      sourceTraderName: monitored.traderName,
      tokenMint,
      tokenSymbol,
      reason: summary,
      fill,
      positionId,
      isSimulated: true,
    });
  }

  private async handlePaperSellOrPartial(
    event: NormalizedTraderActivityEvent,
    monitored: MonitoredTraderWallet,
    idempotencyKey: string,
    nowIso: string,
  ): Promise<CopyEngineActionRecord> {
    const tokenMint = event.tokenMint!;
    const tokenSymbol = event.tokenSymbol ?? tokenMint.slice(0, 6).toUpperCase();
    const openPos = this.findOpenPosition(monitored.walletAddress, tokenMint);

    if (!openPos) {
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: "REJECTED_NO_OPEN_POSITION",
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint,
        tokenSymbol,
        reason: `No open paper position for ${tokenSymbol} from ${monitored.traderName} to exit.`,
        isSimulated: true,
      });
    }

    const market = this.marketContextResolver(event);
    const referencePriceSol =
      market?.referencePriceSol ?? deriveImpliedPriceFromEvent(event) ?? openPos.currentPriceSol;
    const priceSource = market?.priceSource ?? "ONCHAIN_IMPLIED_ESTIMATE";
    const poolLiquiditySol = market?.liquiditySol ?? 100;

    const isPartial =
      event.classification === "PARTIAL_SELL" &&
      typeof event.partialSellPct === "number" &&
      event.partialSellPct > 0 &&
      event.partialSellPct < 99.5;

    const exitFraction = isPartial ? Math.min(Math.max(event.partialSellPct! / 100, 0.01), 1) : 1;
    const tokenQuantityToSell = Number((openPos.tokenQuantity * exitFraction).toFixed(9));
    const costBasisSol = Number((openPos.sizeSol * exitFraction).toFixed(9));
    const maxSlippageBps =
      this.riskSettings.maxSlippageBps ?? DEFAULT_PHASE5_RISK_LIMITS.maxSlippageBps;

    const execRes = simulatePaperExecution({
      idempotencyKey,
      actionType: isPartial ? "PARTIAL_SELL" : "SELL",
      side: "SELL",
      tokenMint,
      tokenSymbol: openPos.tokenSymbol,
      mode: "PAPER",
      emergencyStopped: this.emergencyStopped,
      referencePriceSol,
      priceSource,
      tokenQuantityToSell,
      costBasisSol,
      poolLiquiditySol,
      maxSlippageBps,
    });

    if (!execRes.accepted || !execRes.fill) {
      const reason = execRes.reason ?? "Simulated paper SELL rejected.";
      await this.logToPersistence("GUARD", reason, {
        positionId: openPos.id,
        walletAddress: monitored.walletAddress,
        txSignature: event.txSignature,
      });
      return this.recordAudit({
        id: this.nextId("act"),
        timestamp: nowIso,
        idempotencyKey,
        outcome: reason.toLowerCase().includes("slippage") ? "REJECTED_SLIPPAGE" : "REJECTED_RISK",
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        sourceTraderName: monitored.traderName,
        tokenMint,
        tokenSymbol: openPos.tokenSymbol,
        reason,
        positionId: openPos.id,
        isSimulated: true,
      });
    }

    const fill = execRes.fill;

    // DB-backed idempotency check on bot_orders
    if (this.persistence) {
      const ordRes = await this.persistence.recordPaperOrder({
        idempotencyKey,
        mode: "PAPER",
        side: "SELL",
        tokenMint,
        tokenSymbol: openPos.tokenSymbol,
        requestedSol: Math.max(0.000000001, fill.grossSol),
        executedPriceSol: fill.executedPriceSol,
        emergencyStopped: this.emergencyStopped,
        positionId: openPos.id,
        sourceWalletAddress: monitored.walletAddress,
        sourceTxSignature: event.txSignature,
        actionType: isPartial ? "PARTIAL_SELL" : "SELL",
        tokenQuantity: fill.tokenQuantity,
        referencePriceSol: fill.referencePriceSol,
        slippageBps: fill.slippageBps,
        feeSol: fill.totalFeeSol,
        realizedPnlSol: fill.realizedPnlSol,
      });

      if (ordRes.ok && ordRes.duplicate) {
        this.processedActionKeys.add(idempotencyKey);
        return this.recordAudit({
          id: this.nextId("act"),
          timestamp: nowIso,
          idempotencyKey,
          outcome: "SKIPPED_DUPLICATE",
          sourceWalletAddress: monitored.walletAddress,
          sourceTxSignature: event.txSignature,
          sourceTraderName: monitored.traderName,
          tokenMint,
          tokenSymbol: openPos.tokenSymbol,
          reason: "DB idempotency guard prevented duplicate paper SELL order.",
          positionId: openPos.id,
          isSimulated: true,
        });
      }
    }

    const nextRealizedForPos = Number((openPos.realizedPnlSol + fill.realizedPnlSol).toFixed(9));
    const nextFeesForPos = Number((openPos.feesPaidSol + fill.totalFeeSol).toFixed(9));
    const remainingQty = Number(Math.max(0, openPos.tokenQuantity - fill.tokenQuantity).toFixed(9));
    const remainingSizeSol = Number(Math.max(0, openPos.sizeSol - costBasisSol).toFixed(9));
    const fullyClosed = !isPartial || remainingQty <= 0.000001 || remainingSizeSol <= 0.000001;

    if (fullyClosed) {
      openPos.status = "closed";
      openPos.tokenQuantity = 0;
      openPos.currentPriceSol = fill.executedPriceSol;
      openPos.exitPriceSol = fill.executedPriceSol;
      openPos.realizedPnlSol = nextRealizedForPos;
      openPos.unrealizedPnlSol = 0;
      openPos.feesPaidSol = nextFeesForPos;
      openPos.closeReason = isPartial ? "copied_partial_sell" : "copied_sell";
      openPos.closedAt = nowIso;
      if (isPartial) openPos.partialExitCount += 1;

      if (this.persistence) {
        await this.persistence.closePaperPosition({
          positionId: openPos.id,
          realizedPnlSol: nextRealizedForPos,
          exitPriceSol: fill.executedPriceSol,
          feesPaidSol: nextFeesForPos,
          closeReason: openPos.closeReason,
        });
      }
    } else {
      openPos.tokenQuantity = remainingQty;
      openPos.sizeSol = remainingSizeSol;
      openPos.currentPriceSol = fill.executedPriceSol;
      openPos.realizedPnlSol = nextRealizedForPos;
      openPos.feesPaidSol = nextFeesForPos;
      openPos.partialExitCount += 1;
      openPos.unrealizedPnlSol = computeUnrealizedPnlSol(openPos);

      if (this.persistence) {
        await this.persistence.updatePaperPositionPartialExit({
          positionId: openPos.id,
          remainingSizeSol,
          remainingTokenQuantity: remainingQty,
          currentPriceSol: fill.executedPriceSol,
          cumulativeRealizedPnlSol: nextRealizedForPos,
          cumulativeFeesPaidSol: nextFeesForPos,
          partialExitCount: openPos.partialExitCount,
        });
      }
    }

    this.availableCapitalSol = Number((this.availableCapitalSol + fill.netSol).toFixed(9));
    this.realizedPnlSol = Number((this.realizedPnlSol + fill.realizedPnlSol).toFixed(9));
    this.dailyRealizedPnlSol = Number((this.dailyRealizedPnlSol + fill.realizedPnlSol).toFixed(9));
    this.processedActionKeys.add(idempotencyKey);

    const actionLabel = isPartial
      ? `PAPER PARTIAL SELL (${Math.round(exitFraction * 100)}%)`
      : "PAPER SELL (CLOSE)";
    const summary = `${actionLabel} ${openPos.tokenSymbol}: ${fill.netSol.toFixed(4)} SOL net @ ${fill.executedPriceSol.toFixed(6)} SOL (realized ${fill.realizedPnlSol >= 0 ? "+" : ""}${fill.realizedPnlSol.toFixed(4)} SOL).`;
    await this.logToPersistence("INFO", summary, {
      positionId: openPos.id,
      orderId: fill.orderId,
      partial: isPartial,
      fullyClosed,
    });
    await this.persistBalanceSnapshot();

    return this.recordAudit({
      id: this.nextId("act"),
      timestamp: nowIso,
      idempotencyKey,
      outcome: isPartial ? "EXECUTED_PAPER_PARTIAL_SELL" : "EXECUTED_PAPER_SELL",
      sourceWalletAddress: monitored.walletAddress,
      sourceTxSignature: event.txSignature,
      sourceTraderName: monitored.traderName,
      tokenMint,
      tokenSymbol: openPos.tokenSymbol,
      reason: summary,
      fill,
      positionId: openPos.id,
      isSimulated: true,
    });
  }

  /**
   * Separate configurable Emergency Paper-Exit Action.
   *
   * Unlike the STOP button (which halts new entries while keeping existing positions open),
   * this action must be explicitly invoked and is gated by `riskSettings.emergencyPaperExitEnabled`.
   * It simulates exiting all currently open paper positions and logs a complete audit trail.
   */
  public async executeEmergencyPaperExitAll(
    reason = "Manual emergency paper-exit triggered by operator.",
  ): Promise<CopyEngineActionRecord[]> {
    assertPaperTradingOnly();
    this.maybeResetDailyPnl();
    const nowIso = new Date(this.nowFn()).toISOString();

    const enabled =
      this.riskSettings.emergencyPaperExitEnabled ??
      DEFAULT_PHASE5_RISK_LIMITS.emergencyPaperExitEnabled;

    if (!enabled) {
      return [
        this.recordAudit({
          id: this.nextId("act"),
          timestamp: nowIso,
          idempotencyKey: this.nextId("emergency_disabled"),
          outcome: "REJECTED_DISABLED",
          sourceWalletAddress: null,
          sourceTxSignature: null,
          sourceTraderName: null,
          tokenMint: null,
          tokenSymbol: null,
          reason: "Emergency paper-exit is disabled in Risk Settings.",
          isSimulated: true,
        }),
      ];
    }

    const openPositions = this.getOpenPositions();
    const records: CopyEngineActionRecord[] = [];

    for (const pos of openPositions) {
      const idempotencyKey = `emergency_paper_exit:${pos.id}:${this.nowFn()}`;
      const execRes = simulatePaperExecution({
        idempotencyKey,
        actionType: "EMERGENCY_EXIT",
        side: "SELL",
        tokenMint: pos.tokenMint,
        tokenSymbol: pos.tokenSymbol,
        mode: "PAPER",
        emergencyStopped: this.emergencyStopped,
        referencePriceSol: pos.currentPriceSol,
        priceSource: "SIMULATED_MARKET_MODEL",
        tokenQuantityToSell: pos.tokenQuantity,
        costBasisSol: pos.sizeSol,
        poolLiquiditySol: 100,
        maxSlippageBps: 2500,
      });

      if (!execRes.accepted || !execRes.fill) continue;
      const fill = execRes.fill;

      const nextRealized = Number((pos.realizedPnlSol + fill.realizedPnlSol).toFixed(9));
      const nextFees = Number((pos.feesPaidSol + fill.totalFeeSol).toFixed(9));

      pos.status = "closed";
      pos.tokenQuantity = 0;
      pos.exitPriceSol = fill.executedPriceSol;
      pos.currentPriceSol = fill.executedPriceSol;
      pos.realizedPnlSol = nextRealized;
      pos.unrealizedPnlSol = 0;
      pos.feesPaidSol = nextFees;
      pos.closeReason = "emergency_paper_exit";
      pos.closedAt = nowIso;

      this.availableCapitalSol = Number((this.availableCapitalSol + fill.netSol).toFixed(9));
      this.realizedPnlSol = Number((this.realizedPnlSol + fill.realizedPnlSol).toFixed(9));
      this.dailyRealizedPnlSol = Number((this.dailyRealizedPnlSol + fill.realizedPnlSol).toFixed(9));

      if (this.persistence) {
        await this.persistence.closePaperPosition({
          positionId: pos.id,
          realizedPnlSol: nextRealized,
          exitPriceSol: fill.executedPriceSol,
          feesPaidSol: nextFees,
          closeReason: "emergency_paper_exit",
        });
        await this.persistence.recordPaperOrder({
          idempotencyKey,
          mode: "PAPER",
          side: "SELL",
          tokenMint: pos.tokenMint,
          tokenSymbol: pos.tokenSymbol,
          requestedSol: Math.max(0.000000001, fill.grossSol),
          executedPriceSol: fill.executedPriceSol,
          emergencyStopped: this.emergencyStopped,
          positionId: pos.id,
          actionType: "EMERGENCY_EXIT",
          tokenQuantity: fill.tokenQuantity,
          referencePriceSol: fill.referencePriceSol,
          slippageBps: fill.slippageBps,
          feeSol: fill.totalFeeSol,
          realizedPnlSol: fill.realizedPnlSol,
        });
      }

      const summary = `EMERGENCY PAPER EXIT ${pos.tokenSymbol}: ${fill.netSol.toFixed(4)} SOL net (${reason}).`;
      await this.logToPersistence("WARN", summary, { positionId: pos.id, orderId: fill.orderId });

      records.push(
        this.recordAudit({
          id: this.nextId("act"),
          timestamp: nowIso,
          idempotencyKey,
          outcome: "EXECUTED_EMERGENCY_PAPER_EXIT",
          sourceWalletAddress: pos.sourceWalletAddress || null,
          sourceTxSignature: pos.sourceTxSignature || null,
          sourceTraderName: pos.sourceTraderName,
          tokenMint: pos.tokenMint,
          tokenSymbol: pos.tokenSymbol,
          reason: summary,
          fill,
          positionId: pos.id,
          isSimulated: true,
        }),
      );
    }

    if (records.length > 0) {
      await this.persistBalanceSnapshot();
    }

    return records;
  }

  private computeTotalPortfolioSol(): number {
    const openValue = this.getOpenPositions().reduce(
      (sum, p) => sum + p.sizeSol + p.unrealizedPnlSol,
      0,
    );
    return Math.max(0.000001, Number((this.availableCapitalSol + openValue).toFixed(9)));
  }

  private async persistBalanceSnapshot(): Promise<void> {
    if (!this.persistence) return;
    const open = this.getOpenPositions();
    const unrealized = open.reduce((sum, p) => sum + p.unrealizedPnlSol, 0);
    await this.persistence.recordWalletBalance({
      totalSol: this.computeTotalPortfolioSol(),
      availableSol: this.availableCapitalSol,
      realizedPnlSol: this.realizedPnlSol,
      unrealizedPnlSol: Number(unrealized.toFixed(9)),
    });
  }
}
