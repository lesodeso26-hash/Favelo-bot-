import type { RiskSettingsState } from "../../types/domain";

export interface RiskEvaluationInput {
  orderSizeSol: number;
  walletBalanceSol: number;
  currentOpenPositions: number;
  dailyRealizedPnlPct: number;
  tokenVerified: boolean;
  scamFlagged: boolean;
  /** Phase 5 optional risk inputs (all backwards compatible with Phase 0-4 callers) */
  currentTraderExposureSol?: number;
  tokenLiquiditySol?: number | null;
  estimatedSlippageBps?: number | null;
  existingOpenPositionForToken?: boolean;
  providersHealthy?: boolean;
  providerOutageReason?: string | null;
}

export interface RiskEvaluationResult {
  approved: boolean;
  violations: string[];
  pausedByProviderOutage?: boolean;
}

export const DEFAULT_PHASE5_RISK_LIMITS = Object.freeze({
  maxExposurePerTraderPct: 25.0,
  minLiquiditySol: 25.0,
  maxSlippageBps: 300,
  pauseOnProviderOutage: true,
  emergencyPaperExitEnabled: true,
});

export const DEFAULT_RISK_SETTINGS: RiskSettingsState = {
  riskPerTradePct: 5.0,
  maxPositionSizePct: 10.0,
  stopLossPct: -10.0,
  takeProfitPct: 25.0,
  dailyLossLimitPct: -20.0,
  maxOpenPositions: 8,
  maxPositionsCap: 50,
  riskMode: "Normal",
  verifiedTokensOnly: true,
  antiScamFilter: true,
  maxExposurePerTraderPct: DEFAULT_PHASE5_RISK_LIMITS.maxExposurePerTraderPct,
  minLiquiditySol: DEFAULT_PHASE5_RISK_LIMITS.minLiquiditySol,
  maxSlippageBps: DEFAULT_PHASE5_RISK_LIMITS.maxSlippageBps,
  pauseOnProviderOutage: DEFAULT_PHASE5_RISK_LIMITS.pauseOnProviderOutage,
  emergencyPaperExitEnabled: DEFAULT_PHASE5_RISK_LIMITS.emergencyPaperExitEnabled,
};

export function evaluateOrderRisk(
  input: RiskEvaluationInput,
  settings: RiskSettingsState,
): RiskEvaluationResult {
  const violations: string[] = [];
  let pausedByProviderOutage = false;

  const pauseOnOutage =
    settings.pauseOnProviderOutage ?? DEFAULT_PHASE5_RISK_LIMITS.pauseOnProviderOutage;
  if (pauseOnOutage && input.providersHealthy === false) {
    pausedByProviderOutage = true;
    violations.push(
      input.providerOutageReason
        ? `New entries paused due to provider outage: ${input.providerOutageReason}`
        : "New entries paused: critical market data or RPC provider is unavailable.",
    );
  }

  if (input.orderSizeSol <= 0 || !Number.isFinite(input.orderSizeSol)) {
    violations.push("Order size must be a positive finite SOL amount.");
  }

  if (input.existingOpenPositionForToken === true) {
    violations.push(
      "Automatic averaging down is disabled: an open paper position already exists for this token.",
    );
  }

  if (input.currentOpenPositions >= settings.maxOpenPositions) {
    violations.push(`Max open positions reached (${settings.maxOpenPositions}).`);
  }

  if (input.walletBalanceSol > 0) {
    const positionPct = (input.orderSizeSol / input.walletBalanceSol) * 100;
    if (positionPct > settings.maxPositionSizePct) {
      violations.push(
        `Order size (${positionPct.toFixed(1)}%) exceeds max position size (${settings.maxPositionSizePct}%).`,
      );
    }

    if (typeof input.currentTraderExposureSol === "number") {
      const maxTraderExposurePct =
        settings.maxExposurePerTraderPct ?? DEFAULT_PHASE5_RISK_LIMITS.maxExposurePerTraderPct;
      const projectedExposurePct =
        ((input.currentTraderExposureSol + input.orderSizeSol) / input.walletBalanceSol) * 100;
      if (projectedExposurePct > maxTraderExposurePct) {
        violations.push(
          `Projected exposure for copied trader (${projectedExposurePct.toFixed(1)}%) exceeds max exposure per trader (${maxTraderExposurePct.toFixed(1)}%).`,
        );
      }
    }
  }

  if (input.dailyRealizedPnlPct <= settings.dailyLossLimitPct) {
    violations.push(
      `Daily loss limit triggered (${input.dailyRealizedPnlPct.toFixed(1)}% <= ${settings.dailyLossLimitPct}%).`,
    );
  }

  if (input.tokenLiquiditySol !== undefined) {
    const minLiquiditySol =
      settings.minLiquiditySol ?? DEFAULT_PHASE5_RISK_LIMITS.minLiquiditySol;
    if (
      input.tokenLiquiditySol === null ||
      !Number.isFinite(input.tokenLiquiditySol) ||
      input.tokenLiquiditySol < minLiquiditySol
    ) {
      const liqLabel =
        input.tokenLiquiditySol === null || !Number.isFinite(input.tokenLiquiditySol)
          ? "unknown"
          : `${input.tokenLiquiditySol.toFixed(2)} SOL`;
      violations.push(
        `Insufficient token liquidity (${liqLabel} < minimum ${minLiquiditySol.toFixed(2)} SOL).`,
      );
    }
  }

  if (input.estimatedSlippageBps !== undefined) {
    const maxSlippageBps =
      settings.maxSlippageBps ?? DEFAULT_PHASE5_RISK_LIMITS.maxSlippageBps;
    if (
      input.estimatedSlippageBps === null ||
      !Number.isFinite(input.estimatedSlippageBps) ||
      input.estimatedSlippageBps > maxSlippageBps
    ) {
      const slipLabel =
        input.estimatedSlippageBps === null || !Number.isFinite(input.estimatedSlippageBps)
          ? "unknown"
          : `${Math.round(input.estimatedSlippageBps)} bps`;
      violations.push(
        `Estimated slippage (${slipLabel}) exceeds max permitted slippage (${maxSlippageBps} bps).`,
      );
    }
  }

  if (settings.verifiedTokensOnly && !input.tokenVerified) {
    violations.push("Token is not verified (Verified Tokens Only is enabled).");
  }

  if (settings.antiScamFilter && input.scamFlagged) {
    violations.push("Token blocked by Anti-Scam Filter.");
  }

  return {
    approved: violations.length === 0,
    violations,
    pausedByProviderOutage,
  };
}
