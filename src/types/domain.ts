export type TradingMode = "PAPER_ONLY";

export type NavSection =
  | "dashboard"
  | "traders"
  | "wallets"
  | "signals"
  | "positions"
  | "risk"
  | "settings"
  | "logs"
  | "statistics"
  | "system";

export type Timeframe = "1H" | "1D" | "1W" | "1M" | "ALL";

export type RiskLevel = "Low" | "Medium" | "High";
export type RiskMode = "Conservative" | "Normal" | "Aggressive";

export interface TraderRankItem {
  id: string;
  rank: number;
  name: string;
  walletShort: string;
  avatarBg: string;
  avatarEmoji: string;
  profitPct: number;
  winratePct: number;
  status: "Active" | "Paused";
  isDemo: true;
}

export interface ActivityEvent {
  id: string;
  idempotencyKey: string;
  traderName: string;
  walletShort: string;
  avatarBg: string;
  avatarEmoji: string;
  side: "BUY" | "SELL";
  tokenSymbol: string;
  tokenEmoji: string;
  amountLabel: string;
  timestamp: string;
  isDemo: boolean;
}

export interface TopTokenItem {
  rank: number;
  name: string;
  symbol: string;
  emoji: string;
  change24hPct: number;
  volumeSol: number;
  risk: RiskLevel;
  verified: boolean;
  isDemo: true;
}

export interface PaperPosition {
  id: string;
  rank: number;
  tokenName: string;
  symbol: string;
  emoji: string;
  tokenMint?: string;
  entryPrice: number;
  currentPrice: number;
  exitPrice?: number | null;
  pnlPct: number;
  realizedPnlSol?: number;
  unrealizedPnlSol?: number;
  sizeSol: number;
  initialSizeSol?: number;
  tokenQuantity?: number;
  feesPaidSol?: number;
  partialExitCount?: number;
  sourceTraderName?: string | null;
  sourceWalletAddress?: string | null;
  sourceTxSignature?: string | null;
  closeReason?: string | null;
  positionState?: "open" | "closed";
  status: "Profit" | "Loss";
  openedAt: string;
  closedAt?: string | null;
  isSimulated?: true;
  isDemo: boolean;
}

export interface RiskSettingsState {
  riskPerTradePct: number;
  maxPositionSizePct: number;
  stopLossPct: number;
  takeProfitPct: number;
  dailyLossLimitPct: number;
  maxOpenPositions: number;
  maxPositionsCap: number;
  riskMode: RiskMode;
  verifiedTokensOnly: boolean;
  antiScamFilter: boolean;
  /** Phase 5 configurable risk limits (with safe defaults when omitted) */
  maxExposurePerTraderPct?: number;
  minLiquiditySol?: number;
  maxSlippageBps?: number;
  pauseOnProviderOutage?: boolean;
  emergencyPaperExitEnabled?: boolean;
}

export interface ServiceHealthItem {
  id: string;
  name: string;
  status: "Connected" | "Standby" | "Active" | "Halted" | "Locked";
  detail: string;
  tone: "emerald" | "cyan" | "amber" | "rose";
}

export interface PortfolioPoint {
  label: string;
  portfolioEur: number;
  solBenchmarkEur: number;
}

export interface ExecutionLogEntry {
  id: string;
  timestamp: string;
  level: "INFO" | "WARN" | "GUARD";
  module: string;
  message: string;
}
