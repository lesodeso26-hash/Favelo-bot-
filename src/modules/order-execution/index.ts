import { assertPaperTradingOnly } from "../../config/runtime";

export interface CopyOrderRequest {
  idempotencyKey: string;
  tokenSymbol: string;
  side: "BUY" | "SELL";
  sizeSol: number;
  mode: "PAPER" | "LIVE";
  emergencyStopped: boolean;
}

export interface CopyOrderResult {
  accepted: boolean;
  executionMode: "PAPER";
  orderId?: string;
  reason?: string;
}

export type PaperExecutionActionType = "BUY" | "SELL" | "PARTIAL_SELL" | "EMERGENCY_EXIT";

export interface PaperExecutionRequest {
  idempotencyKey: string;
  actionType: PaperExecutionActionType;
  side: "BUY" | "SELL";
  tokenMint: string;
  tokenSymbol: string;
  mode: "PAPER" | "LIVE";
  emergencyStopped: boolean;
  /** Reference token price in SOL (explicitly simulated or derived from on-chain swap ratio). */
  referencePriceSol: number;
  priceSource: "ONCHAIN_IMPLIED_ESTIMATE" | "SIMULATED_MARKET_MODEL";
  /** For BUY: SOL amount to spend. For SELL / PARTIAL_SELL: optional SOL notional (computed from tokenQuantity * price). */
  sizeSol?: number;
  /** For SELL / PARTIAL_SELL / EMERGENCY_EXIT: exact token quantity being exited. */
  tokenQuantityToSell?: number;
  /** Cost basis in SOL for the portion being exited (used to calculate realized PnL accurately). */
  costBasisSol?: number;
  /** Pool liquidity in SOL (used to estimate realistic price impact / slippage). */
  poolLiquiditySol: number;
  /** Maximum permitted slippage in basis points (e.g. 300 = 3.0%). */
  maxSlippageBps: number;
  /** Base simulated slippage in bps before size impact (default 35 bps). */
  baseSlippageBps?: number;
  /** Simulated DEX / protocol fee in bps (default 100 bps = 1.0%, matching Pump.fun/DEX). */
  protocolFeeBps?: number;
  /** Simulated Solana priority + base tx fee in SOL (default 0.000005 SOL). */
  networkFeeSol?: number;
}

export interface PaperExecutionFill {
  orderId: string;
  executionMode: "PAPER";
  isSimulated: true;
  onChainTxSubmitted: false;
  actionType: PaperExecutionActionType;
  side: "BUY" | "SELL";
  tokenMint: string;
  tokenSymbol: string;
  priceSource: "ONCHAIN_IMPLIED_ESTIMATE" | "SIMULATED_MARKET_MODEL";
  referencePriceSol: number;
  executedPriceSol: number;
  slippageBps: number;
  protocolFeeSol: number;
  networkFeeSol: number;
  totalFeeSol: number;
  grossSol: number;
  netSol: number;
  tokenQuantity: number;
  realizedPnlSol: number;
  executedAt: string;
}

export interface PaperExecutionResult {
  accepted: boolean;
  executionMode: "PAPER";
  isSimulated: true;
  onChainTxSubmitted: false;
  fill?: PaperExecutionFill;
  estimatedSlippageBps?: number;
  reason?: string;
}

const DEFAULT_BASE_SLIPPAGE_BPS = 35;
const DEFAULT_PROTOCOL_FEE_BPS = 100; // 1.00% simulated DEX fee
const DEFAULT_NETWORK_FEE_SOL = 0.000005;

/**
 * Estimates realistic swap slippage in basis points based on order notional vs pool liquidity.
 * Deterministic and conservative so tests and operators get reproducible simulated fills.
 */
export function estimateSimulatedSlippageBps(
  notionalSol: number,
  poolLiquiditySol: number,
  baseSlippageBps = DEFAULT_BASE_SLIPPAGE_BPS,
): number {
  if (!Number.isFinite(notionalSol) || notionalSol <= 0) return baseSlippageBps;
  if (!Number.isFinite(poolLiquiditySol) || poolLiquiditySol <= 0) return 10_000;
  // Constant-product AMM approximation: price impact ~= notional / (liquidity + notional)
  const impactRatio = notionalSol / (poolLiquiditySol + notionalSol);
  const impactBps = Math.round(impactRatio * 10_000);
  return Math.max(baseSlippageBps, baseSlippageBps + impactBps);
}

/**
 * Order Execution Engine (Phase 0–4 legacy entry point — preserved for compatibility).
 *
 * Live trading is unconditionally blocked. Only simulated paper orders
 * can be acknowledged, and emergency STOP halts all new buys.
 */
export function executePaperOrder(request: CopyOrderRequest): CopyOrderResult {
  assertPaperTradingOnly();

  if (request.mode === "LIVE") {
    return {
      accepted: false,
      executionMode: "PAPER",
      reason: "Live order execution is permanently disabled (Paper Trading Only).",
    };
  }

  if (request.emergencyStopped && request.side === "BUY") {
    return {
      accepted: false,
      executionMode: "PAPER",
      reason: "Emergency STOP is active: all paper buys are paused.",
    };
  }

  if (request.sizeSol <= 0) {
    return {
      accepted: false,
      executionMode: "PAPER",
      reason: "Order size must be greater than 0 SOL.",
    };
  }

  return {
    accepted: true,
    executionMode: "PAPER",
    orderId: `paper_${request.idempotencyKey.slice(0, 12)}`,
  };
}

/**
 * Phase 5 Realistic Simulated Paper Execution Engine.
 *
 * - Strictly PAPER TRADING ONLY (`isSimulated: true`, `onChainTxSubmitted: false`).
 * - Never signs or submits transactions to Solana.
 * - Simulates entry/exit prices, AMM-like slippage, DEX + network fees, token quantities,
 *   partial exits, and realized PnL.
 */
export function simulatePaperExecution(request: PaperExecutionRequest): PaperExecutionResult {
  assertPaperTradingOnly();

  if (request.mode === "LIVE") {
    return {
      accepted: false,
      executionMode: "PAPER",
      isSimulated: true,
      onChainTxSubmitted: false,
      reason: "SECURITY LOCK: Live order execution is permanently disabled (PAPER TRADING ONLY).",
    };
  }

  if (request.emergencyStopped && request.side === "BUY") {
    return {
      accepted: false,
      executionMode: "PAPER",
      isSimulated: true,
      onChainTxSubmitted: false,
      reason: "Emergency STOP is active: all new paper BUY entries are halted.",
    };
  }

  if (!Number.isFinite(request.referencePriceSol) || request.referencePriceSol <= 0) {
    return {
      accepted: false,
      executionMode: "PAPER",
      isSimulated: true,
      onChainTxSubmitted: false,
      reason: "Invalid reference price for simulated paper execution.",
    };
  }

  const protocolFeeBps = Math.max(0, request.protocolFeeBps ?? DEFAULT_PROTOCOL_FEE_BPS);
  const networkFeeSol = Math.max(0, request.networkFeeSol ?? DEFAULT_NETWORK_FEE_SOL);
  const baseSlippageBps = Math.max(0, request.baseSlippageBps ?? DEFAULT_BASE_SLIPPAGE_BPS);

  if (request.side === "BUY") {
    const grossSol = request.sizeSol ?? 0;
    if (!Number.isFinite(grossSol) || grossSol <= 0) {
      return {
        accepted: false,
        executionMode: "PAPER",
        isSimulated: true,
        onChainTxSubmitted: false,
        reason: "Paper BUY size must be greater than 0 SOL.",
      };
    }

    const slippageBps = estimateSimulatedSlippageBps(
      grossSol,
      request.poolLiquiditySol,
      baseSlippageBps,
    );
    if (slippageBps > request.maxSlippageBps) {
      return {
        accepted: false,
        executionMode: "PAPER",
        isSimulated: true,
        onChainTxSubmitted: false,
        estimatedSlippageBps: slippageBps,
        reason: `Simulated BUY slippage (${slippageBps} bps) exceeds max permitted slippage (${request.maxSlippageBps} bps).`,
      };
    }

    const protocolFeeSol = Number(((grossSol * protocolFeeBps) / 10_000).toFixed(9));
    const totalFeeSol = Number((protocolFeeSol + networkFeeSol).toFixed(9));
    const netSolInvested = Math.max(0, grossSol - protocolFeeSol);
    const executedPriceSol = Number(
      (request.referencePriceSol * (1 + slippageBps / 10_000)).toFixed(10),
    );
    const tokenQuantity = Number((netSolInvested / executedPriceSol).toFixed(9));

    return {
      accepted: true,
      executionMode: "PAPER",
      isSimulated: true,
      onChainTxSubmitted: false,
      estimatedSlippageBps: slippageBps,
      fill: {
        orderId: `paper_${request.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24)}`,
        executionMode: "PAPER",
        isSimulated: true,
        onChainTxSubmitted: false,
        actionType: "BUY",
        side: "BUY",
        tokenMint: request.tokenMint,
        tokenSymbol: request.tokenSymbol,
        priceSource: request.priceSource,
        referencePriceSol: request.referencePriceSol,
        executedPriceSol,
        slippageBps,
        protocolFeeSol,
        networkFeeSol,
        totalFeeSol,
        grossSol,
        netSol: Number((grossSol + networkFeeSol).toFixed(9)),
        tokenQuantity,
        realizedPnlSol: 0,
        executedAt: new Date().toISOString(),
      },
    };
  }

  // SELL / PARTIAL_SELL / EMERGENCY_EXIT
  const tokenQuantityToSell = request.tokenQuantityToSell ?? 0;
  if (!Number.isFinite(tokenQuantityToSell) || tokenQuantityToSell <= 0) {
    return {
      accepted: false,
      executionMode: "PAPER",
      isSimulated: true,
      onChainTxSubmitted: false,
      reason: "Paper SELL token quantity must be greater than 0.",
    };
  }

  const approxNotionalSol = tokenQuantityToSell * request.referencePriceSol;
  const rawSlippageBps = estimateSimulatedSlippageBps(
    approxNotionalSol,
    request.poolLiquiditySol,
    baseSlippageBps,
  );

  // For emergency paper exits, cap slippage at 2500 bps rather than blocking the exit;
  // for normal copied SELL / PARTIAL_SELL, respect maxSlippageBps unless emergency exit.
  const isEmergency = request.actionType === "EMERGENCY_EXIT";
  if (!isEmergency && rawSlippageBps > request.maxSlippageBps) {
    return {
      accepted: false,
      executionMode: "PAPER",
      isSimulated: true,
      onChainTxSubmitted: false,
      estimatedSlippageBps: rawSlippageBps,
      reason: `Simulated SELL slippage (${rawSlippageBps} bps) exceeds max permitted slippage (${request.maxSlippageBps} bps).`,
    };
  }

  const slippageBps = Math.min(rawSlippageBps, 2500);
  const executedPriceSol = Number(
    Math.max(0.0000000001, request.referencePriceSol * (1 - slippageBps / 10_000)).toFixed(10),
  );
  const grossSol = Number((tokenQuantityToSell * executedPriceSol).toFixed(9));
  const protocolFeeSol = Number(((grossSol * protocolFeeBps) / 10_000).toFixed(9));
  const totalFeeSol = Number((protocolFeeSol + networkFeeSol).toFixed(9));
  const netSolProceeds = Number(Math.max(0, grossSol - totalFeeSol).toFixed(9));
  const costBasisSol = Math.max(0, request.costBasisSol ?? 0);
  const realizedPnlSol = Number((netSolProceeds - costBasisSol).toFixed(9));

  return {
    accepted: true,
    executionMode: "PAPER",
    isSimulated: true,
    onChainTxSubmitted: false,
    estimatedSlippageBps: slippageBps,
    fill: {
      orderId: `paper_${request.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24)}`,
      executionMode: "PAPER",
      isSimulated: true,
      onChainTxSubmitted: false,
      actionType: request.actionType,
      side: "SELL",
      tokenMint: request.tokenMint,
      tokenSymbol: request.tokenSymbol,
      priceSource: request.priceSource,
      referencePriceSol: request.referencePriceSol,
      executedPriceSol,
      slippageBps,
      protocolFeeSol,
      networkFeeSol,
      totalFeeSol,
      grossSol,
      netSol: netSolProceeds,
      tokenQuantity: tokenQuantityToSell,
      realizedPnlSol,
      executedAt: new Date().toISOString(),
    },
  };
}
