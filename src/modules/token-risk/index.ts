import type { RiskLevel } from "../../types/domain";

/**
 * Token Risk Analysis Module (Phase 0).
 *
 * Scores candidate meme-coins for rug/scam indicators before paper copy execution.
 */
export interface TokenRiskSignals {
  mintAuthorityRenounced: boolean;
  freezeAuthorityRenounced: boolean;
  top10HoldersPct: number;
  liquiditySol: number;
}

export interface TokenRiskAssessment {
  level: RiskLevel;
  score: number;
  warnings: string[];
}

export function assessTokenRisk(signals: TokenRiskSignals): TokenRiskAssessment {
  let score = 0;
  const warnings: string[] = [];

  if (!signals.mintAuthorityRenounced) {
    score += 40;
    warnings.push("Mint authority is still active.");
  }
  if (!signals.freezeAuthorityRenounced) {
    score += 30;
    warnings.push("Freeze authority is still active.");
  }
  if (signals.top10HoldersPct > 50) {
    score += 25;
    warnings.push("High holder concentration (>50% in top 10 wallets).");
  }
  if (signals.liquiditySol < 30) {
    score += 20;
    warnings.push("Low pool liquidity (<30 SOL).");
  }

  const level: RiskLevel = score >= 50 ? "High" : score >= 20 ? "Medium" : "Low";
  return { level, score, warnings };
}
