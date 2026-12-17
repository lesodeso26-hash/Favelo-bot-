/**
 * Phase 6 — Paper-Trading & Trader Performance Analytics Engine.
 *
 * Principles:
 * - Strictly computed from actual persisted paper positions, orders, signals, and events.
 * - Never invents performance numbers: returns `null` (rendered as "N/A") and
 *   `hasSufficientData: false` whenever sample size is insufficient.
 * - Clearly separates Original Wallet Historical Performance from Favelo Bot's
 *   Simulated Copy-Trading (`PAPER`) Performance.
 */

import type { CopyEngineActionRecord } from "../copy-trading";
import type {
  BotPositionRow,
  CopySignalRow,
  TrackedTraderRow,
  TraderEventRow,
  TraderPerformanceRow,
  TraderWalletRow,
} from "../database";

export type AnalyticsTimeframe = "24H" | "7D" | "30D" | "ALL";

export interface EquityCurvePoint {
  timestamp: string;
  label: string;
  cumulativeRealizedPnlSol: number;
  equitySol: number;
  drawdownPct: number;
}

export interface TokenPerformanceBreakdown {
  tokenMint: string;
  tokenSymbol: string;
  totalTrades: number;
  openCount: number;
  closedCount: number;
  winRatePct: number | null;
  realizedPnlSol: number;
  unrealizedPnlSol: number;
  totalVolumeSol: number;
}

export interface CopiedTraderSummary {
  traderId: string | null;
  traderName: string;
  walletAddress: string | null;
  totalCopiedTrades: number;
  openPositions: number;
  closedPositions: number;
  winRatePct: number | null;
  realizedPnlSol: number;
  unrealizedPnlSol: number;
  averageReturnPct: number | null;
  openExposureSol: number;
  riskContributionPct: number | null;
}

export interface PaperPerformanceAnalytics {
  executionMode: "PAPER";
  isSimulated: true;
  timeframe: AnalyticsTimeframe;
  hasSufficientData: boolean;
  insufficientDataReason: string | null;
  totalPaperTrades: number;
  openPositionsCount: number;
  closedPositionsCount: number;
  winningTradesCount: number;
  losingTradesCount: number;
  winRatePct: number | null;
  realizedPnlSol: number;
  unrealizedPnlSol: number;
  totalPnlSol: number;
  grossProfitSol: number;
  grossLossSol: number;
  profitFactor: number | null;
  averageProfitSol: number | null;
  averageLossSol: number | null;
  maxDrawdownSol: number | null;
  maxDrawdownPct: number | null;
  averageHoldingTimeMs: number | null;
  byTrader: CopiedTraderSummary[];
  byToken: TokenPerformanceBreakdown[];
  equityCurve: EquityCurvePoint[];
}

export interface TraderAnalyticsReport {
  traderId: string;
  traderName: string;
  walletAddresses: string[];
  detectedTransactions: number;
  acceptedCopySignals: number;
  rejectedCopySignals: number;
  rejectionReasons: Array<{ reason: string; count: number }>;
  /** Strictly Favelo Bot's simulated PAPER copy performance */
  simulatedCopyPerformance: {
    executionMode: "PAPER";
    isSimulated: true;
    totalCopiedTrades: number;
    closedCopiedTrades: number;
    openCopiedPositions: number;
    winRatePct: number | null;
    realizedPaperPnlSol: number;
    unrealizedPaperPnlSol: number;
    averageReturnPct: number | null;
    openExposureSol: number;
    riskContributionPct: number | null;
  };
  /** Strictly Original Wallet historical on-chain performance (never mixed with copy PnL) */
  originalWalletPerformance: {
    windowLabel: string;
    realizedPnlPct: number;
    winratePct: number;
    totalTrades: number;
    volumeSol: number;
    computedAt: string;
  } | null;
}

const TIMEFRAME_MS: Record<Exclude<AnalyticsTimeframe, "ALL">, number> = {
  "24H": 24 * 60 * 60 * 1000,
  "7D": 7 * 24 * 60 * 60 * 1000,
  "30D": 30 * 24 * 60 * 60 * 1000,
};

function round(value: number, decimals = 6): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function positionUnrealizedPnlSol(pos: BotPositionRow): number {
  if (pos.status !== "open") return 0;
  const entry = Number(pos.entry_price_sol);
  const current = Number(pos.current_price_sol);
  const size = Number(pos.size_sol);
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(current) || !Number.isFinite(size)) {
    return 0;
  }
  if (typeof pos.token_quantity === "number" && pos.token_quantity > 0) {
    return round(pos.token_quantity * current - size, 9);
  }
  return round(size * ((current - entry) / entry), 9);
}

function filterPositionsByTimeframe(
  positions: BotPositionRow[],
  timeframe: AnalyticsTimeframe,
  nowMs: number,
): BotPositionRow[] {
  if (timeframe === "ALL") return positions;
  const cutoffMs = nowMs - TIMEFRAME_MS[timeframe];
  return positions.filter((p) => {
    const refIso = p.status === "closed" && p.closed_at ? p.closed_at : p.opened_at;
    const ms = Date.parse(refIso);
    return !Number.isNaN(ms) && ms >= cutoffMs;
  });
}

/**
 * Computes accurate paper-trading performance analytics strictly from persisted `bot_positions`.
 */
export function computePaperPerformanceAnalytics(
  allPositions: BotPositionRow[],
  options: {
    timeframe?: AnalyticsTimeframe;
    startingCapitalSol?: number;
    nowMs?: number;
  } = {},
): PaperPerformanceAnalytics {
  const timeframe = options.timeframe ?? "ALL";
  const startingCapitalSol = Math.max(0.01, options.startingCapitalSol ?? 25.0);
  const nowMs = options.nowMs ?? Date.now();

  const filtered = filterPositionsByTimeframe(allPositions, timeframe, nowMs);
  const openPositions = filtered.filter((p) => p.status === "open");
  const closedPositions = filtered
    .filter((p) => p.status === "closed")
    .sort((a, b) => (a.closed_at ?? a.opened_at).localeCompare(b.closed_at ?? b.opened_at));

  const totalPaperTrades = filtered.length;
  const openPositionsCount = openPositions.length;
  const closedPositionsCount = closedPositions.length;

  let realizedPnlSol = 0;
  let grossProfitSol = 0;
  let grossLossSol = 0;
  let winningTradesCount = 0;
  let losingTradesCount = 0;
  let totalHoldMs = 0;
  let validHoldCount = 0;

  for (const pos of filtered) {
    // Include partial-exit realized PnL from open positions too
    const r = Number(pos.realized_pnl_sol ?? 0);
    if (Number.isFinite(r)) {
      realizedPnlSol += r;
    }
  }

  for (const pos of closedPositions) {
    const r = Number(pos.realized_pnl_sol ?? 0);
    if (r > 0) {
      winningTradesCount += 1;
      grossProfitSol += r;
    } else if (r < 0) {
      losingTradesCount += 1;
      grossLossSol += Math.abs(r);
    }

    if (pos.opened_at && pos.closed_at) {
      const openMs = Date.parse(pos.opened_at);
      const closeMs = Date.parse(pos.closed_at);
      if (!Number.isNaN(openMs) && !Number.isNaN(closeMs) && closeMs >= openMs) {
        totalHoldMs += closeMs - openMs;
        validHoldCount += 1;
      }
    }
  }

  const unrealizedPnlSol = openPositions.reduce((sum, p) => sum + positionUnrealizedPnlSol(p), 0);
  const totalPnlSol = realizedPnlSol + unrealizedPnlSol;

  const winRatePct =
    closedPositionsCount > 0
      ? round((winningTradesCount / closedPositionsCount) * 100, 2)
      : null;

  const profitFactor =
    grossLossSol > 0
      ? round(grossProfitSol / grossLossSol, 2)
      : grossProfitSol > 0 && closedPositionsCount > 0
        ? null // No losing trades yet -> mathematically infinite; display N/A rather than inventing
        : null;

  const averageProfitSol =
    winningTradesCount > 0 ? round(grossProfitSol / winningTradesCount, 6) : null;
  const averageLossSol =
    losingTradesCount > 0 ? round(-grossLossSol / losingTradesCount, 6) : null;
  const averageHoldingTimeMs =
    validHoldCount > 0 ? Math.round(totalHoldMs / validHoldCount) : null;

  // Equity curve & maximum drawdown across chronological closed trades
  const equityCurve: EquityCurvePoint[] = [];
  let runningRealized = 0;
  let peakEquity = startingCapitalSol;
  let maxDrawdownSol = 0;
  let maxDrawdownPct = 0;

  for (const pos of closedPositions) {
    runningRealized += Number(pos.realized_pnl_sol ?? 0);
    const equitySol = Math.max(0, startingCapitalSol + runningRealized);
    if (equitySol > peakEquity) {
      peakEquity = equitySol;
    }
    const ddSol = Math.max(0, peakEquity - equitySol);
    const ddPct = peakEquity > 0 ? (ddSol / peakEquity) * 100 : 0;
    if (ddSol > maxDrawdownSol) maxDrawdownSol = ddSol;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    const ts = pos.closed_at ?? pos.opened_at;
    equityCurve.push({
      timestamp: ts,
      label: ts.slice(5, 16).replace("T", " "),
      cumulativeRealizedPnlSol: round(runningRealized, 6),
      equitySol: round(equitySol, 6),
      drawdownPct: round(ddPct, 2),
    });
  }

  // Breakdown by token
  const tokenMap = new Map<string, BotPositionRow[]>();
  for (const pos of filtered) {
    const key = pos.token_mint || pos.token_symbol;
    const list = tokenMap.get(key) ?? [];
    list.push(pos);
    tokenMap.set(key, list);
  }
  const byToken: TokenPerformanceBreakdown[] = Array.from(tokenMap.entries())
    .map(([tokenMint, list]) => {
      const closed = list.filter((p) => p.status === "closed");
      const wins = closed.filter((p) => Number(p.realized_pnl_sol ?? 0) > 0).length;
      const realized = list.reduce((s, p) => s + Number(p.realized_pnl_sol ?? 0), 0);
      const unrealized = list.reduce((s, p) => s + positionUnrealizedPnlSol(p), 0);
      const volume = list.reduce(
        (s, p) => s + Number(p.initial_size_sol ?? p.size_sol ?? 0),
        0,
      );
      return {
        tokenMint,
        tokenSymbol: list[0]?.token_symbol ?? tokenMint.slice(0, 6),
        totalTrades: list.length,
        openCount: list.filter((p) => p.status === "open").length,
        closedCount: closed.length,
        winRatePct: closed.length > 0 ? round((wins / closed.length) * 100, 2) : null,
        realizedPnlSol: round(realized, 6),
        unrealizedPnlSol: round(unrealized, 6),
        totalVolumeSol: round(volume, 4),
      };
    })
    .sort((a, b) => b.realizedPnlSol - a.realizedPnlSol);

  // Breakdown by copied trader
  const totalOpenExposureSol = openPositions.reduce((s, p) => s + Number(p.size_sol ?? 0), 0);
  const traderMap = new Map<string, BotPositionRow[]>();
  for (const pos of filtered) {
    const key = pos.source_trader_id ?? pos.source_wallet_address ?? pos.source_trader_name ?? "unattributed";
    const list = traderMap.get(key) ?? [];
    list.push(pos);
    traderMap.set(key, list);
  }
  const byTrader: CopiedTraderSummary[] = Array.from(traderMap.entries())
    .map(([_key, list]) => {
      const open = list.filter((p) => p.status === "open");
      const closed = list.filter((p) => p.status === "closed");
      const wins = closed.filter((p) => Number(p.realized_pnl_sol ?? 0) > 0).length;
      const realized = list.reduce((s, p) => s + Number(p.realized_pnl_sol ?? 0), 0);
      const unrealized = open.reduce((s, p) => s + positionUnrealizedPnlSol(p), 0);
      const openExposure = open.reduce((s, p) => s + Number(p.size_sol ?? 0), 0);
      const returnPcts = closed
        .map((p) => {
          const basis = Number(p.initial_size_sol ?? p.size_sol ?? 0);
          return basis > 0 ? (Number(p.realized_pnl_sol ?? 0) / basis) * 100 : null;
        })
        .filter((v): v is number => v !== null);
      const avgReturnPct =
        returnPcts.length > 0
          ? round(returnPcts.reduce((s, v) => s + v, 0) / returnPcts.length, 2)
          : null;

      return {
        traderId: list[0]?.source_trader_id ?? null,
        traderName: list[0]?.source_trader_name ?? "Unattributed Paper Trade",
        walletAddress: list[0]?.source_wallet_address ?? null,
        totalCopiedTrades: list.length,
        openPositions: open.length,
        closedPositions: closed.length,
        winRatePct: closed.length > 0 ? round((wins / closed.length) * 100, 2) : null,
        realizedPnlSol: round(realized, 6),
        unrealizedPnlSol: round(unrealized, 6),
        averageReturnPct: avgReturnPct,
        openExposureSol: round(openExposure, 4),
        riskContributionPct:
          totalOpenExposureSol > 0 ? round((openExposure / totalOpenExposureSol) * 100, 2) : null,
      };
    })
    .sort((a, b) => b.realizedPnlSol - a.realizedPnlSol);

  const hasSufficientData = closedPositionsCount >= 1;
  const insufficientDataReason =
    totalPaperTrades === 0
      ? `No persisted paper trades in the ${timeframe} window yet.`
      : closedPositionsCount === 0
        ? "No closed paper positions yet — win rate, profit factor, drawdown, and hold time require at least 1 closed trade."
        : null;

  return {
    executionMode: "PAPER",
    isSimulated: true,
    timeframe,
    hasSufficientData,
    insufficientDataReason,
    totalPaperTrades,
    openPositionsCount,
    closedPositionsCount,
    winningTradesCount,
    losingTradesCount,
    winRatePct,
    realizedPnlSol: round(realizedPnlSol, 6),
    unrealizedPnlSol: round(unrealizedPnlSol, 6),
    totalPnlSol: round(totalPnlSol, 6),
    grossProfitSol: round(grossProfitSol, 6),
    grossLossSol: round(grossLossSol, 6),
    profitFactor,
    averageProfitSol,
    averageLossSol,
    maxDrawdownSol: closedPositionsCount > 0 ? round(maxDrawdownSol, 6) : null,
    maxDrawdownPct: closedPositionsCount > 0 ? round(maxDrawdownPct, 2) : null,
    averageHoldingTimeMs,
    byTrader,
    byToken,
    equityCurve,
  };
}

/**
 * Computes per-trader analytics clearly separating Original Wallet Performance from
 * Favelo Bot's Simulated Copy-Trading (`PAPER`) Performance.
 */
export function computeTraderPerformanceAnalytics(input: {
  traders: TrackedTraderRow[];
  wallets: TraderWalletRow[];
  events: TraderEventRow[];
  signals: CopySignalRow[];
  positions: BotPositionRow[];
  performance: TraderPerformanceRow[];
  engineAuditTrail?: CopyEngineActionRecord[];
}): TraderAnalyticsReport[] {
  const totalOpenExposureSol = input.positions
    .filter((p) => p.status === "open")
    .reduce((sum, p) => sum + Number(p.size_sol ?? 0), 0);

  return input.traders.map((trader) => {
    const traderWallets = input.wallets.filter((w) => w.trader_id === trader.id);
    const walletIds = new Set(traderWallets.map((w) => w.id));
    const walletAddrs = new Set(traderWallets.map((w) => w.public_address));

    const traderEvents = input.events.filter((ev) => walletIds.has(ev.trader_wallet_id));
    const traderEventIds = new Set(traderEvents.map((ev) => ev.id));

    const traderSignals = input.signals.filter((s) => traderEventIds.has(s.trader_event_id));
    const auditForTrader = (input.engineAuditTrail ?? []).filter(
      (a) =>
        (a.sourceWalletAddress && walletAddrs.has(a.sourceWalletAddress)) ||
        a.sourceTraderName === trader.display_name,
    );

    const rejectionMap = new Map<string, number>();
    let acceptedCount = 0;
    let rejectedCount = 0;

    for (const sig of traderSignals) {
      if (sig.decision === "approved" || sig.decision === "executed_paper") {
        acceptedCount += 1;
      } else if (sig.decision === "rejected") {
        rejectedCount += 1;
        const reason = sig.rejection_reason ?? "Risk check rejected";
        rejectionMap.set(reason, (rejectionMap.get(reason) ?? 0) + 1);
      }
    }

    for (const act of auditForTrader) {
      if (
        act.outcome === "EXECUTED_PAPER_BUY" ||
        act.outcome === "EXECUTED_PAPER_SELL" ||
        act.outcome === "EXECUTED_PAPER_PARTIAL_SELL"
      ) {
        acceptedCount += 1;
      } else if (
        act.outcome === "REJECTED_RISK" ||
        act.outcome === "REJECTED_SLIPPAGE" ||
        act.outcome === "REJECTED_UNVERIFIED_OR_UNKNOWN" ||
        act.outcome === "HALTED_BY_STOP" ||
        act.outcome === "PAUSED_PROVIDER_OUTAGE"
      ) {
        rejectedCount += 1;
        rejectionMap.set(act.reason, (rejectionMap.get(act.reason) ?? 0) + 1);
      }
    }

    const traderPositions = input.positions.filter(
      (p) =>
        p.source_trader_id === trader.id ||
        (p.source_wallet_address && walletAddrs.has(p.source_wallet_address)),
    );
    const openPos = traderPositions.filter((p) => p.status === "open");
    const closedPos = traderPositions.filter((p) => p.status === "closed");
    const wins = closedPos.filter((p) => Number(p.realized_pnl_sol ?? 0) > 0).length;
    const realizedPnl = traderPositions.reduce((s, p) => s + Number(p.realized_pnl_sol ?? 0), 0);
    const unrealizedPnl = openPos.reduce((s, p) => s + positionUnrealizedPnlSol(p), 0);
    const openExposure = openPos.reduce((s, p) => s + Number(p.size_sol ?? 0), 0);

    const returnPcts = closedPos
      .map((p) => {
        const basis = Number(p.initial_size_sol ?? p.size_sol ?? 0);
        return basis > 0 ? (Number(p.realized_pnl_sol ?? 0) / basis) * 100 : null;
      })
      .filter((v): v is number => v !== null);
    const avgReturnPct =
      returnPcts.length > 0
        ? round(returnPcts.reduce((s, v) => s + v, 0) / returnPcts.length, 2)
        : null;

    // Original wallet performance (strictly separated from simulated copy performance)
    const walletPerf =
      input.performance.find((p) => p.trader_id === trader.id && p.window_label === "30d") ??
      input.performance.find((p) => p.trader_id === trader.id) ??
      null;

    return {
      traderId: trader.id,
      traderName: trader.display_name,
      walletAddresses: Array.from(walletAddrs),
      detectedTransactions: traderEvents.length,
      acceptedCopySignals: acceptedCount,
      rejectedCopySignals: rejectedCount,
      rejectionReasons: Array.from(rejectionMap.entries())
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count),
      simulatedCopyPerformance: {
        executionMode: "PAPER",
        isSimulated: true,
        totalCopiedTrades: traderPositions.length,
        closedCopiedTrades: closedPos.length,
        openCopiedPositions: openPos.length,
        winRatePct: closedPos.length > 0 ? round((wins / closedPos.length) * 100, 2) : null,
        realizedPaperPnlSol: round(realizedPnl, 6),
        unrealizedPaperPnlSol: round(unrealizedPnl, 6),
        averageReturnPct: avgReturnPct,
        openExposureSol: round(openExposure, 4),
        riskContributionPct:
          totalOpenExposureSol > 0 ? round((openExposure / totalOpenExposureSol) * 100, 2) : null,
      },
      originalWalletPerformance: walletPerf
        ? {
            windowLabel: walletPerf.window_label,
            realizedPnlPct: Number(walletPerf.realized_pnl_pct),
            winratePct: Number(walletPerf.winrate_pct),
            totalTrades: Number(walletPerf.total_trades),
            volumeSol: Number(walletPerf.volume_sol),
            computedAt: walletPerf.computed_at,
          }
        : null,
    };
  });
}

export function formatHoldingDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "N/A";
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  if (mins < 60) return `${mins}m ${totalSec % 60}s`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}
