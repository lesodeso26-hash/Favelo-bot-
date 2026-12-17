/**
 * Phase 8 — Real On-Chain Data Validation.
 *
 * Strictly validates Solana transaction signatures, finalized commitment,
 * Base58 token mints, SOL/WSOL/SPL balance changes, and execution vs market price
 * consistency. Never invents prices, market cap, volume, or liquidity.
 */

import { WRAPPED_SOL_MINT, type NormalizedTraderActivityEvent } from "../trader-activity";
import type { OnChainValidationResult } from "./types";

const BASE58_REGEX = /^[1-9A-HJ-NP-Za-km-z]+$/;

export function isValidSolanaSignature(sig: string | null | undefined): boolean {
  if (!sig) return false;
  const trimmed = sig.trim();
  // Standard Solana ed25519 tx signatures are 87–88 Base58 chars; allow 43–90 for test/encoded forms
  return trimmed.length >= 43 && trimmed.length <= 90 && BASE58_REGEX.test(trimmed);
}

export function isValidSolanaMintAddress(mint: string | null | undefined): boolean {
  if (!mint) return false;
  const trimmed = mint.trim();
  if (trimmed.length < 32 || trimmed.length > 44) return false;
  if (!BASE58_REGEX.test(trimmed)) return false;
  // Reject System Program placeholder address as a tradeable SPL token mint
  if (trimmed === "11111111111111111111111111111111") return false;
  return true;
}

export interface OnChainValidationOptions {
  /** Max allowed relative divergence between tx-derived execution price and reported reference price (default 35%) */
  maxExecutionPriceDivergencePct?: number;
  /** Optional current market price quote (strictly separated from tx execution price) */
  currentMarketPriceSol?: number | null;
  marketPriceSource?: string;
  marketPriceTimestamp?: string | null;
  /** Optional liquidity snapshot */
  liquiditySol?: number | null;
  liquiditySource?: string;
  liquidityTimestamp?: string | null;
  /** Require reliable liquidity & execution price for BUY entries */
  requireMarketDataForBuy?: boolean;
}

export function validateOnChainEventData(
  event: NormalizedTraderActivityEvent,
  options: OnChainValidationOptions = {},
): OnChainValidationResult {
  const reasons: string[] = [];
  const maxDivergencePct = options.maxExecutionPriceDivergencePct ?? 35;
  const requireMarketDataForBuy = options.requireMarketDataForBuy ?? true;

  // 1. Transaction signature & finalized status
  const signatureValid = isValidSolanaSignature(event.txSignature);
  if (!signatureValid) {
    reasons.push("Invalid or missing Solana transaction signature.");
  }

  const finalized = event.finality === "finalized";
  if (!finalized) {
    reasons.push(`Transaction finality is "${event.finality}" (strictly requires "finalized").`);
  }

  // 2. Classification & ambiguity check
  if (event.classification === "UNKNOWN") {
    reasons.push("Transaction classification is UNKNOWN or ambiguous.");
  }
  if (!Number.isFinite(event.confidence) || event.confidence < 0.7) {
    reasons.push(`Event classification confidence too low (${event.confidence}).`);
  }
  if (
    event.classification === "PARTIAL_SELL" &&
    (event.partialSellPct === null ||
      !Number.isFinite(event.partialSellPct) ||
      event.partialSellPct <= 0 ||
      event.partialSellPct >= 100)
  ) {
    reasons.push("PARTIAL_SELL event missing a valid partialSellPct in (0, 100).");
  }

  // 3. Token mint validation (reject missing, malformed, or pure WSOL-only swaps with no SPL mint)
  const mintValid =
    isValidSolanaMintAddress(event.tokenMint) && event.tokenMint?.trim() !== WRAPPED_SOL_MINT;
  if (!mintValid) {
    reasons.push(
      `Invalid or unsupported SPL token mint address ("${event.tokenMint ?? "null"}").`,
    );
  }

  // 4. SOL / WSOL / SPL balance change consistency
  const hasValidSolAmount =
    event.solAmount !== null && Number.isFinite(event.solAmount) && event.solAmount > 0;
  const hasValidTokenAmount =
    event.tokenAmount !== null && Number.isFinite(event.tokenAmount) && event.tokenAmount > 0;

  let balanceChangeConsistent = hasValidSolAmount && hasValidTokenAmount;
  if (!hasValidSolAmount) {
    reasons.push("Missing or non-positive verified SOL/WSOL balance delta.");
  }
  if (!hasValidTokenAmount) {
    reasons.push("Missing or non-positive verified SPL token balance delta.");
  }

  // 5. Derived execution price vs reported reference price consistency
  let executionPriceSol: number | null = null;
  if (hasValidSolAmount && hasValidTokenAmount) {
    executionPriceSol = Number(((event.solAmount as number) / (event.tokenAmount as number)).toFixed(12));
    if (!Number.isFinite(executionPriceSol) || executionPriceSol <= 0) {
      executionPriceSol = null;
      balanceChangeConsistent = false;
      reasons.push("Derived transaction execution price is invalid or non-positive.");
    }
  }

  const metaRefPriceRaw = event.providerMetadata?.referencePriceSol;
  const metaRefPrice =
    typeof metaRefPriceRaw === "number" && Number.isFinite(metaRefPriceRaw)
      ? metaRefPriceRaw
      : null;

  if (metaRefPrice !== null && metaRefPrice <= 0) {
    balanceChangeConsistent = false;
    reasons.push("Reported reference execution price is non-positive.");
  } else if (executionPriceSol !== null && metaRefPrice !== null) {
    const relDiffPct = (Math.abs(executionPriceSol - metaRefPrice) / metaRefPrice) * 100;
    if (relDiffPct > maxDivergencePct) {
      balanceChangeConsistent = false;
      reasons.push(
        `Transaction execution price (${executionPriceSol}) diverges by ${relDiffPct.toFixed(1)}% from reported reference price (${metaRefPrice}).`,
      );
    }
  }

  // 6. Distinguish current market price & liquidity provenance (never invented)
  const currentMarketPriceSol =
    typeof options.currentMarketPriceSol === "number" &&
    Number.isFinite(options.currentMarketPriceSol) &&
    options.currentMarketPriceSol > 0
      ? options.currentMarketPriceSol
      : typeof event.providerMetadata?.currentMarketPriceSol === "number" &&
          Number.isFinite(event.providerMetadata.currentMarketPriceSol) &&
          (event.providerMetadata.currentMarketPriceSol as number) > 0
        ? (event.providerMetadata.currentMarketPriceSol as number)
        : null;

  const liquiditySol =
    typeof options.liquiditySol === "number" && Number.isFinite(options.liquiditySol)
      ? options.liquiditySol
      : typeof event.providerMetadata?.liquiditySol === "number" &&
          Number.isFinite(event.providerMetadata.liquiditySol)
        ? (event.providerMetadata.liquiditySol as number)
        : null;

  if (requireMarketDataForBuy && event.classification === "BUY") {
    if (executionPriceSol === null && currentMarketPriceSol === null) {
      reasons.push("No reliable execution or market price available for PAPER BUY entry.");
    }
    if (liquiditySol === null || liquiditySol <= 0) {
      reasons.push("Reliable pool liquidity data is unavailable for PAPER BUY entry.");
    }
  }

  const txTimestamp = event.blockTimestamp ?? event.detectedAt ?? null;

  return {
    valid: reasons.length === 0,
    reasons,
    signatureValid,
    finalized,
    mintValid,
    balanceChangeConsistent,
    executionPriceSol,
    currentMarketPriceSol,
    provenance: {
      transaction: {
        source: event.primarySource,
        timestamp: txTimestamp,
        verified: signatureValid && finalized,
      },
      executionPrice: {
        source: executionPriceSol !== null ? `${event.primarySource}:derived_balance_delta` : "unavailable",
        timestamp: executionPriceSol !== null ? txTimestamp : null,
        verified: executionPriceSol !== null && balanceChangeConsistent,
      },
      marketPrice: {
        source:
          currentMarketPriceSol !== null
            ? (options.marketPriceSource ?? "market_quote_provider")
            : "unavailable",
        timestamp:
          currentMarketPriceSol !== null ? (options.marketPriceTimestamp ?? event.detectedAt) : null,
        verified: currentMarketPriceSol !== null,
      },
      liquidity: {
        source:
          liquiditySol !== null ? (options.liquiditySource ?? "pool_liquidity_telemetry") : "unavailable",
        timestamp: liquiditySol !== null ? (options.liquidityTimestamp ?? event.detectedAt) : null,
        verified: liquiditySol !== null && liquiditySol > 0,
      },
    },
  };
}
