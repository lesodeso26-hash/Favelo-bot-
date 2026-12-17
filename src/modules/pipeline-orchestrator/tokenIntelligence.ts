/**
 * Phase 8 — Conservative Token Intelligence & Safety Evaluator.
 *
 * Rules:
 * - Evaluates verified mint, pool liquidity, token age (when verifiable),
 *   holder concentration (when reliable), sudden liquidity changes, suspicious
 *   token characteristics, and metadata support.
 * - Uses conservative rejection when essential data is missing or incomplete.
 * - NEVER claims a token is "safe" merely because no risk signal was detected.
 */

import { isValidSolanaMintAddress } from "./onChainValidation";
import type { TokenIntelligenceInput, TokenSafetyAssessment } from "./types";

export function evaluateTokenSafety(
  input: TokenIntelligenceInput,
  nowIso = new Date().toISOString(),
): TokenSafetyAssessment {
  const reasons: string[] = [];
  const warnings: string[] = [];
  let incompleteDataRejection = false;

  // Track completeness across 7 core intelligence signals
  let availableSignals = 0;
  const totalSignals = 7;

  // 1. Mint validity & verification
  if (!isValidSolanaMintAddress(input.tokenMint)) {
    reasons.push(`Invalid Solana token mint address: "${input.tokenMint}".`);
  }
  if (input.verifiedMint === null || input.verifiedMint === undefined) {
    incompleteDataRejection = true;
    reasons.push("Token mint verification status is unavailable (conservative rejection).");
  } else {
    availableSignals += 1;
    if (!input.verifiedMint) {
      reasons.push("Token mint is not verified.");
    }
  }

  // 2. Metadata support
  if (input.metadataSupported === false) {
    reasons.push("Unsupported or missing on-chain token metadata.");
  } else if (input.metadataSupported === true) {
    availableSignals += 1;
  } else if (!input.tokenSymbol || input.tokenSymbol.trim().length === 0) {
    incompleteDataRejection = true;
    reasons.push("Token symbol / metadata is missing.");
  } else {
    availableSignals += 1;
  }

  // 3. Pool liquidity
  if (
    input.liquiditySol === null ||
    input.liquiditySol === undefined ||
    !Number.isFinite(input.liquiditySol)
  ) {
    incompleteDataRejection = true;
    reasons.push("Pool liquidity data is missing (conservative rejection).");
  } else {
    availableSignals += 1;
    if (input.liquiditySol < input.minLiquiditySol) {
      reasons.push(
        `Pool liquidity (${input.liquiditySol.toFixed(2)} SOL) is below minimum threshold (${input.minLiquiditySol.toFixed(2)} SOL).`,
      );
    }
  }

  // 4. Liquidity drop check (when prior snapshot is available)
  const maxDropPct = input.maxLiquidityDropPct ?? 40;
  if (
    typeof input.previousLiquiditySol === "number" &&
    input.previousLiquiditySol > 0 &&
    typeof input.liquiditySol === "number" &&
    Number.isFinite(input.liquiditySol)
  ) {
    availableSignals += 1;
    const dropPct = ((input.previousLiquiditySol - input.liquiditySol) / input.previousLiquiditySol) * 100;
    if (dropPct >= maxDropPct) {
      reasons.push(
        `Sudden pool liquidity drop detected (-${dropPct.toFixed(1)}% vs previous snapshot).`,
      );
    } else if (dropPct >= maxDropPct * 0.6) {
      warnings.push(`Moderate pool liquidity decline (-${dropPct.toFixed(1)}%).`);
    }
  }

  // 5. Token age (when verifiable)
  const minAgeHours = input.minTokenAgeHours ?? 1;
  if (typeof input.tokenAgeHours === "number" && Number.isFinite(input.tokenAgeHours)) {
    availableSignals += 1;
    if (input.tokenAgeHours < minAgeHours) {
      reasons.push(
        `Token age (${input.tokenAgeHours.toFixed(2)}h) is below conservative minimum (${minAgeHours}h).`,
      );
    }
  } else {
    warnings.push("Token age could not be independently verified.");
  }

  // 6. Holder concentration (when reliable data is available)
  const maxTop10 = input.maxTop10HoldersPct ?? 60;
  if (typeof input.top10HoldersPct === "number" && Number.isFinite(input.top10HoldersPct)) {
    availableSignals += 1;
    if (input.top10HoldersPct > maxTop10) {
      reasons.push(
        `Top-10 holder concentration (${input.top10HoldersPct.toFixed(1)}%) exceeds ${maxTop10}% limit.`,
      );
    } else if (input.top10HoldersPct > maxTop10 * 0.8) {
      warnings.push(`Elevated top-10 holder concentration (${input.top10HoldersPct.toFixed(1)}%).`);
    }
  } else {
    warnings.push("Holder concentration telemetry unavailable.");
  }

  // 7. Suspicious token characteristics (scam flag, mint/freeze authorities)
  let checkedSuspicious = false;
  if (input.scamFlagged === true) {
    checkedSuspicious = true;
    reasons.push("Token is flagged as suspicious / potential scam.");
  } else if (input.scamFlagged === false) {
    checkedSuspicious = true;
  }
  if (input.mintAuthorityRenounced === false) {
    checkedSuspicious = true;
    reasons.push("Mint authority is still active (supply can be inflated).");
  } else if (input.mintAuthorityRenounced === true) {
    checkedSuspicious = true;
  }
  if (input.freezeAuthorityRenounced === false) {
    checkedSuspicious = true;
    reasons.push("Freeze authority is still active (accounts can be frozen).");
  } else if (input.freezeAuthorityRenounced === true) {
    checkedSuspicious = true;
  }
  if (checkedSuspicious) {
    availableSignals += 1;
  }

  const dataCompletenessPct = Math.round((availableSignals / totalSignals) * 100);
  const allowed = reasons.length === 0;

  return {
    allowed,
    verdict: allowed
      ? "ELIGIBLE_WITH_CHECKS"
      : incompleteDataRejection && reasons.length === 1
        ? "REJECTED_INCOMPLETE_DATA"
        : incompleteDataRejection
          ? "REJECTED_INCOMPLETE_DATA"
          : "REJECTED_RISK",
    safetyDisclaimer: allowed
      ? "NO_BLOCKING_RISK_DETECTED_NOT_GUARANTEED_SAFE"
      : "BLOCKED_BY_CONSERVATIVE_RULES",
    reasons,
    warnings,
    dataCompletenessPct,
    checkedAt: nowIso,
  };
}
