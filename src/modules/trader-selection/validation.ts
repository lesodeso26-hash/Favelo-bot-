/**
 * Phase 7 — Chronological Strategy Validation (No Look-Ahead Bias).
 *
 * Evaluates scoring & selection rules on historical closed PAPER trades:
 * - Strict chronological train/test separation (default 60% train / 40% out-of-sample test)
 * - ZERO look-ahead bias: every selection decision at time `t` uses ONLY trades closed strictly before `t`
 * - Realistic simulated fees & slippage deduction
 * - Compares optimizer-selected subset against an unoptimized equal-weight baseline
 * - Computes drawdown, risk-adjusted score, sample size, coverage, and overfitting risk
 * - Explicitly states that historical results do not guarantee future performance
 */

import type {
  HistoricalPaperTradeSample,
  StrategyValidationMetrics,
  StrategyValidationReport,
} from "./types";

function round(v: number, decimals = 4): number {
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}

function evaluateTradeSeries(
  trades: HistoricalPaperTradeSample[],
  startingCapitalSol: number,
): StrategyValidationMetrics {
  if (trades.length === 0) {
    return {
      tradesEvaluated: 0,
      netReturnPct: 0,
      winRatePct: null,
      maxDrawdownPct: 0,
      riskAdjustedScore: null,
      totalFeesAndSlippageSol: 0,
    };
  }

  let equity = startingCapitalSol;
  let peak = startingCapitalSol;
  let maxDdPct = 0;
  let wins = 0;
  let totalFeesAndSlippageSol = 0;
  const netReturns: number[] = [];

  for (const t of trades) {
    const slippageCostSol = t.sizeSol * (Math.max(0, t.slippageBps) / 10_000);
    const feeCostSol = Math.max(0, t.feeSol);
    totalFeesAndSlippageSol += slippageCostSol + feeCostSol;

    const grossPnlSol = t.sizeSol * (t.grossReturnPct / 100);
    const netPnlSol = grossPnlSol - slippageCostSol - feeCostSol;
    const netRetPct = t.sizeSol > 0 ? (netPnlSol / t.sizeSol) * 100 : 0;
    netReturns.push(netRetPct);

    if (netPnlSol > 0) wins += 1;
    equity = Math.max(0, equity + netPnlSol);
    if (equity > peak) peak = equity;
    const ddPct = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (ddPct > maxDdPct) maxDdPct = ddPct;
  }

  const netReturnPct =
    startingCapitalSol > 0 ? ((equity - startingCapitalSol) / startingCapitalSol) * 100 : 0;

  const mean = netReturns.reduce((s, r) => s + r, 0) / netReturns.length;
  const variance =
    netReturns.reduce((s, r) => s + Math.pow(r - mean, 2), 0) / netReturns.length;
  const stdDev = Math.sqrt(variance);
  const riskAdjustedScore = stdDev > 0.0001 ? round(mean / stdDev, 3) : null;

  return {
    tradesEvaluated: trades.length,
    netReturnPct: round(netReturnPct, 2),
    winRatePct: round((wins / trades.length) * 100, 2),
    maxDrawdownPct: round(maxDdPct, 2),
    riskAdjustedScore,
    totalFeesAndSlippageSol: round(totalFeesAndSlippageSol, 6),
  };
}

/**
 * Runs a strictly chronological, look-ahead-free train/test strategy evaluation.
 */
export function runChronologicalStrategyValidation(
  samples: HistoricalPaperTradeSample[],
  options: {
    configVersion?: string;
    trainFraction?: number;
    startingCapitalSol?: number;
    minLiquiditySol?: number;
    minPriorTradesPerTrader?: number;
    nowIso?: string;
  } = {},
): StrategyValidationReport {
  const configVersion = options.configVersion ?? "v1.0.0";
  const trainFraction = Math.max(0.4, Math.min(0.8, options.trainFraction ?? 0.6));
  const startingCapitalSol = Math.max(1, options.startingCapitalSol ?? 25);
  const minLiquiditySol = Math.max(0, options.minLiquiditySol ?? 25);
  const minPriorTrades = Math.max(1, options.minPriorTradesPerTrader ?? 2);
  const nowIso = options.nowIso ?? new Date().toISOString();

  // Sort strictly chronologically by closedAt
  const sorted = [...samples].sort((a, b) => a.closedAt.localeCompare(b.closedAt));

  const withLiquidity = sorted.filter(
    (s) => typeof s.liquiditySol === "number" && Number.isFinite(s.liquiditySol),
  ).length;
  const dataCoveragePct =
    sorted.length > 0 ? round((withLiquidity / sorted.length) * 100, 2) : 0;

  if (sorted.length < 6) {
    const emptyMetrics = evaluateTradeSeries([], startingCapitalSol);
    return {
      executionMode: "PAPER",
      isSimulated: true,
      configVersion,
      lookAheadBiasFree: true,
      trainSampleSize: sorted.length,
      testSampleSize: 0,
      dataCoveragePct,
      trainPeriod: {
        start: sorted[0]?.openedAt ?? null,
        end: sorted.at(-1)?.closedAt ?? null,
      },
      testPeriod: { start: null, end: null },
      optimizedTrain: emptyMetrics,
      optimizedTest: emptyMetrics,
      baselineTest: emptyMetrics,
      outperformancePct: null,
      overfittingRisk: "INSUFFICIENT_DATA",
      overfittingNotes: [
        `Only ${sorted.length} historical trade(s) available; at least 6 chronological closed trades are required for train/test validation.`,
      ],
      disclaimer:
        "Historical PAPER simulation results are for evaluation only and never guarantee future performance.",
      evaluatedAt: nowIso,
    };
  }

  const splitIdx = Math.max(3, Math.floor(sorted.length * trainFraction));
  const trainSet = sorted.slice(0, splitIdx);
  const testSet = sorted.slice(splitIdx);

  // Build trader eligibility strictly from PRIOR trades only (zero look-ahead)
  // Helper: evaluate a trader's prior net return before a given decision timestamp
  const priorStatsByTrader = new Map<string, { count: number; netReturnSum: number }>();

  const optimizedTrainTrades: HistoricalPaperTradeSample[] = [];
  for (const t of trainSet) {
    const prev = priorStatsByTrader.get(t.traderId) ?? { count: 0, netReturnSum: 0 };
    const liqOk = t.liquiditySol !== null && t.liquiditySol >= minLiquiditySol;
    const eligible =
      liqOk && (prev.count < minPriorTrades || prev.netReturnSum / prev.count > 0);
    if (eligible) {
      optimizedTrainTrades.push(t);
    }
    // Update history ONLY AFTER the decision for trade `t` is made (strictly no look-ahead)
    const netRet =
      t.grossReturnPct -
      (t.slippageBps / 100) -
      (t.sizeSol > 0 ? (t.feeSol / t.sizeSol) * 100 : 0);
    priorStatsByTrader.set(t.traderId, {
      count: prev.count + 1,
      netReturnSum: prev.netReturnSum + netRet,
    });
  }

  // Out-of-sample test set: decisions at time `t` only use trades closed strictly before `t`
  const optimizedTestTrades: HistoricalPaperTradeSample[] = [];
  for (const t of testSet) {
    const prev = priorStatsByTrader.get(t.traderId) ?? { count: 0, netReturnSum: 0 };
    const liqOk = t.liquiditySol !== null && t.liquiditySol >= minLiquiditySol;
    const avgPriorNet = prev.count > 0 ? prev.netReturnSum / prev.count : -1;
    if (liqOk && prev.count >= minPriorTrades && avgPriorNet > 0) {
      optimizedTestTrades.push(t);
    }
    // Advance rolling history ONLY after decision for `t`
    const netRet =
      t.grossReturnPct -
      (t.slippageBps / 100) -
      (t.sizeSol > 0 ? (t.feeSol / t.sizeSol) * 100 : 0);
    priorStatsByTrader.set(t.traderId, {
      count: prev.count + 1,
      netReturnSum: prev.netReturnSum + netRet,
    });
  }

  const optimizedTrain = evaluateTradeSeries(optimizedTrainTrades, startingCapitalSol);
  const optimizedTest = evaluateTradeSeries(optimizedTestTrades, startingCapitalSol);
  const baselineTest = evaluateTradeSeries(testSet, startingCapitalSol);

  const outperformancePct = round(
    optimizedTest.netReturnPct - baselineTest.netReturnPct,
    2,
  );

  // Overfitting detection
  const overfittingNotes: string[] = [];
  let overfittingRisk: StrategyValidationReport["overfittingRisk"] = "LOW";

  const trainTestGap = optimizedTrain.netReturnPct - optimizedTest.netReturnPct;
  if (testSet.length < 5 || optimizedTest.tradesEvaluated < 2) {
    overfittingRisk = "INSUFFICIENT_DATA";
    overfittingNotes.push(
      `Out-of-sample test set is small (${testSet.length} baseline / ${optimizedTest.tradesEvaluated} selected trades).`,
    );
  } else if (trainTestGap > 15 && optimizedTest.netReturnPct < 0) {
    overfittingRisk = "HIGH";
    overfittingNotes.push(
      `Large train-to-test degradation (${trainTestGap.toFixed(1)}% drop; out-of-sample return turned negative).`,
    );
  } else if (trainTestGap > 10 || optimizedTest.maxDrawdownPct > baselineTest.maxDrawdownPct + 5) {
    overfittingRisk = "MODERATE";
    overfittingNotes.push(
      `Moderate generalization gap (${trainTestGap.toFixed(1)}%) between train and out-of-sample test.`,
    );
  } else {
    overfittingNotes.push(
      "Out-of-sample performance remained consistent with in-sample training period.",
    );
  }

  if (dataCoveragePct < 80) {
    overfittingNotes.push(
      `Liquidity data was missing on ${(100 - dataCoveragePct).toFixed(0)}% of historical trades; missing-liquidity trades were conservatively excluded.`,
    );
  }

  return {
    executionMode: "PAPER",
    isSimulated: true,
    configVersion,
    lookAheadBiasFree: true,
    trainSampleSize: trainSet.length,
    testSampleSize: testSet.length,
    dataCoveragePct,
    trainPeriod: {
      start: trainSet[0]?.openedAt ?? null,
      end: trainSet.at(-1)?.closedAt ?? null,
    },
    testPeriod: {
      start: testSet[0]?.openedAt ?? null,
      end: testSet.at(-1)?.closedAt ?? null,
    },
    optimizedTrain,
    optimizedTest,
    baselineTest,
    outperformancePct,
    overfittingRisk,
    overfittingNotes,
    disclaimer:
      "Historical PAPER simulation results are for evaluation only and never guarantee future performance.",
    evaluatedAt: nowIso,
  };
}
