/**
 * Phase 7 — Per-Trader Copy Configuration & Global Safety Limit Clamping.
 *
 * Strict invariants:
 * - New traders ALWAYS default to `copyEnabled: false` (explicit user activation required).
 * - Individual trader settings NEVER override global risk limits.
 * - Pause and manual resume are explicit operator actions.
 */

import type { RiskSettingsState } from "../../types/domain";
import { DEFAULT_PHASE5_RISK_LIMITS } from "../risk-management";
import type { EffectiveTraderCopyLimits, TraderCopyConfig } from "./types";

export function createDefaultTraderCopyConfig(
  traderId: string,
  nowIso = new Date().toISOString(),
): TraderCopyConfig {
  return {
    traderId,
    executionMode: "PAPER",
    copyEnabled: false, // NEVER auto-enabled by high score
    isPaused: false,
    pauseReason: null,
    positionSizeMultiplier: 1.0,
    maxExposurePct: 15.0,
    maxOpenPositions: 3,
    maxSlippageBps: 250,
    minLiquiditySol: 30.0,
    individualRiskLimitPct: 3.0,
    activatedByUserAt: null,
    updatedAt: nowIso,
  };
}

/**
 * Explicit user activation/deactivation of copying for a single trader.
 */
export function setTraderCopyEnabledExplicitly(
  config: TraderCopyConfig,
  enabled: boolean,
  nowIso = new Date().toISOString(),
): TraderCopyConfig {
  return {
    ...config,
    executionMode: "PAPER",
    copyEnabled: enabled,
    activatedByUserAt: enabled ? (config.activatedByUserAt ?? nowIso) : config.activatedByUserAt,
    updatedAt: nowIso,
  };
}

export function pauseTraderCopying(
  config: TraderCopyConfig,
  reason: string,
  nowIso = new Date().toISOString(),
): TraderCopyConfig {
  return {
    ...config,
    isPaused: true,
    pauseReason: reason.trim() || "Paused by operator.",
    updatedAt: nowIso,
  };
}

export function resumeTraderCopyingManually(
  config: TraderCopyConfig,
  nowIso = new Date().toISOString(),
): TraderCopyConfig {
  return {
    ...config,
    isPaused: false,
    pauseReason: null,
    updatedAt: nowIso,
  };
}

/**
 * Resolves effective copy limits for a trader by clamping EVERY individual setting
 * against the global RiskSettingsState. Global safety limits ALWAYS win.
 */
export function resolveEffectiveTraderLimits(
  traderConfig: TraderCopyConfig | null | undefined,
  globalRisk: RiskSettingsState,
): EffectiveTraderCopyLimits {
  if (!traderConfig) {
    return {
      traderId: "unknown",
      canCopy: false,
      blockReason:
        "Trader has no explicit copy activation (new traders are disabled by default).",
      effectivePositionSizeMultiplier: 1.0,
      effectiveMaxExposurePct:
        globalRisk.maxExposurePerTraderPct ?? DEFAULT_PHASE5_RISK_LIMITS.maxExposurePerTraderPct,
      effectiveMaxOpenPositions: globalRisk.maxOpenPositions,
      effectiveMaxSlippageBps:
        globalRisk.maxSlippageBps ?? DEFAULT_PHASE5_RISK_LIMITS.maxSlippageBps,
      effectiveMinLiquiditySol:
        globalRisk.minLiquiditySol ?? DEFAULT_PHASE5_RISK_LIMITS.minLiquiditySol,
      effectiveRiskPerTradePct: globalRisk.riskPerTradePct,
      clampedByGlobalLimits: [],
    };
  }

  const globalMaxExposure =
    globalRisk.maxExposurePerTraderPct ?? DEFAULT_PHASE5_RISK_LIMITS.maxExposurePerTraderPct;
  const globalMaxOpen = Math.min(globalRisk.maxOpenPositions, globalRisk.maxPositionsCap);
  const globalMaxSlippage =
    globalRisk.maxSlippageBps ?? DEFAULT_PHASE5_RISK_LIMITS.maxSlippageBps;
  const globalMinLiquidity =
    globalRisk.minLiquiditySol ?? DEFAULT_PHASE5_RISK_LIMITS.minLiquiditySol;
  const globalRiskPerTrade = globalRisk.riskPerTradePct;

  const clampedByGlobalLimits: string[] = [];

  const effectiveMaxExposurePct = Math.min(traderConfig.maxExposurePct, globalMaxExposure);
  if (traderConfig.maxExposurePct > globalMaxExposure) {
    clampedByGlobalLimits.push(
      `maxExposurePct clamped from ${traderConfig.maxExposurePct}% to global ${globalMaxExposure}%`,
    );
  }

  const effectiveMaxOpenPositions = Math.min(traderConfig.maxOpenPositions, globalMaxOpen);
  if (traderConfig.maxOpenPositions > globalMaxOpen) {
    clampedByGlobalLimits.push(
      `maxOpenPositions clamped from ${traderConfig.maxOpenPositions} to global ${globalMaxOpen}`,
    );
  }

  const effectiveMaxSlippageBps = Math.min(traderConfig.maxSlippageBps, globalMaxSlippage);
  if (traderConfig.maxSlippageBps > globalMaxSlippage) {
    clampedByGlobalLimits.push(
      `maxSlippageBps clamped from ${traderConfig.maxSlippageBps} to global ${globalMaxSlippage} bps`,
    );
  }

  const effectiveMinLiquiditySol = Math.max(traderConfig.minLiquiditySol, globalMinLiquidity);
  if (traderConfig.minLiquiditySol < globalMinLiquidity) {
    clampedByGlobalLimits.push(
      `minLiquiditySol raised from ${traderConfig.minLiquiditySol} to global ${globalMinLiquidity} SOL`,
    );
  }

  const effectiveRiskPerTradePct = Math.min(
    traderConfig.individualRiskLimitPct,
    globalRiskPerTrade,
  );
  if (traderConfig.individualRiskLimitPct > globalRiskPerTrade) {
    clampedByGlobalLimits.push(
      `individualRiskLimitPct clamped from ${traderConfig.individualRiskLimitPct}% to global ${globalRiskPerTrade}%`,
    );
  }

  const effectivePositionSizeMultiplier = Math.max(
    0.1,
    Math.min(traderConfig.positionSizeMultiplier, 3.0),
  );

  let canCopy = true;
  let blockReason: string | null = null;
  if (!traderConfig.copyEnabled) {
    canCopy = false;
    blockReason = "Copying is disabled for this trader (requires explicit user activation).";
  } else if (traderConfig.isPaused) {
    canCopy = false;
    blockReason = `Trader copying is paused: ${traderConfig.pauseReason ?? "Manual pause active."}`;
  }

  return {
    traderId: traderConfig.traderId,
    canCopy,
    blockReason,
    effectivePositionSizeMultiplier,
    effectiveMaxExposurePct,
    effectiveMaxOpenPositions,
    effectiveMaxSlippageBps,
    effectiveMinLiquiditySol,
    effectiveRiskPerTradePct,
    clampedByGlobalLimits,
  };
}
