/**
 * Phase 8 — Paper-Trading Reconciliation Engine.
 *
 * Verifies consistency across:
 * - Source transactions (`trader_events`)
 * - Copy signals (`copy_signals`)
 * - Paper orders (`bot_orders`)
 * - Paper positions (`bot_positions`)
 * - Partial exits & closed positions
 * - Realized & unrealized PnL vs analytics summaries
 *
 * Strictly READ-ONLY: detects inconsistencies and emits structured findings
 * for incident logging. NEVER silently mutates historical execution records.
 */

import { computePaperPerformanceAnalytics } from "../analytics";
import type {
  BotOrderRow,
  BotPositionRow,
  CopySignalRow,
  TraderEventRow,
} from "../database";
import type { PaperReconciliationReport, ReconciliationFinding } from "./types";

function round(v: number, decimals = 6): number {
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}

export interface PaperReconciliationInput {
  events: TraderEventRow[];
  signals: CopySignalRow[];
  orders: BotOrderRow[];
  positions: BotPositionRow[];
  nowIso?: string;
}

export function reconcilePaperTradingState(
  input: PaperReconciliationInput,
): PaperReconciliationReport {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const findings: ReconciliationFinding[] = [];
  let seq = 0;

  const addFinding = (
    severity: ReconciliationFinding["severity"],
    category: ReconciliationFinding["category"],
    entityId: string,
    message: string,
    details: Record<string, string | number | boolean | null>,
  ) => {
    seq += 1;
    findings.push({
      id: `recon_${seq}_${category.toLowerCase()}`,
      severity,
      category,
      entityId,
      message,
      details,
    });
  };

  const eventIds = new Set(input.events.map((e) => e.id));
  const positionById = new Map(input.positions.map((p) => [p.id, p]));
  const positionBySourceSig = new Map<string, BotPositionRow[]>();

  for (const pos of input.positions) {
    if (pos.source_tx_signature) {
      const key = `${pos.source_wallet_address ?? ""}:${pos.source_tx_signature}`;
      const list = positionBySourceSig.get(key) ?? [];
      list.push(pos);
      positionBySourceSig.set(key, list);
    }
  }

  // 1. Signals must reference known source events (when events are provided)
  if (input.events.length > 0) {
    for (const sig of input.signals) {
      if (sig.trader_event_id && !eventIds.has(sig.trader_event_id)) {
        addFinding(
          "warn",
          "UNLINKED_SIGNAL",
          sig.id,
          `Copy signal ${sig.id} references missing source event ${sig.trader_event_id}.`,
          { signalId: sig.id, traderEventId: sig.trader_event_id },
        );
      }
    }
  }

  // 2. Orders: verify PAPER mode, duplicate idempotency keys, and position linkage
  const seenOrderKeys = new Set<string>();
  for (const ord of input.orders) {
    if (ord.execution_mode !== "PAPER" || !ord.is_simulated) {
      addFinding(
        "critical",
        "SAFETY_MODE_VIOLATION",
        ord.id,
        `Order ${ord.id} has non-PAPER execution_mode="${ord.execution_mode}" or is_simulated=false.`,
        {
          orderId: ord.id,
          executionMode: ord.execution_mode,
          isSimulated: Boolean(ord.is_simulated),
        },
      );
    }

    if (ord.idempotency_key) {
      if (seenOrderKeys.has(ord.idempotency_key)) {
        addFinding(
          "critical",
          "DUPLICATE_EXECUTION",
          ord.id,
          `Duplicate order idempotency_key detected: ${ord.idempotency_key}.`,
          { orderId: ord.id, idempotencyKey: ord.idempotency_key },
        );
      }
      seenOrderKeys.add(ord.idempotency_key);
    }

    if (ord.status === "simulated_filled" && ord.position_id && !positionById.has(ord.position_id)) {
      addFinding(
        "critical",
        "ORPHAN_ORDER",
        ord.id,
        `Filled PAPER order ${ord.id} points to missing position ${ord.position_id}.`,
        { orderId: ord.id, positionId: ord.position_id },
      );
    }
  }

  // 3. Positions: verify PAPER mode, duplicate source tx per wallet, closed state, partial exits
  let directRealizedPnlSol = 0;
  let directUnrealizedPnlSol = 0;
  let openCount = 0;
  let closedCount = 0;

  for (const [key, list] of positionBySourceSig.entries()) {
    if (list.length > 1) {
      addFinding(
        "critical",
        "DUPLICATE_EXECUTION",
        list[0].id,
        `Multiple paper positions (${list.length}) created for the same wallet+tx key "${key}".`,
        { walletTxKey: key, count: list.length },
      );
    }
  }

  for (const pos of input.positions) {
    if (pos.execution_mode !== "PAPER" || !pos.is_simulated) {
      addFinding(
        "critical",
        "SAFETY_MODE_VIOLATION",
        pos.id,
        `Position ${pos.id} violates PAPER-only invariant.`,
        {
          positionId: pos.id,
          executionMode: pos.execution_mode,
          isSimulated: Boolean(pos.is_simulated),
        },
      );
    }

    if (pos.status === "open") {
      openCount += 1;
      if (Number(pos.size_sol) < 0 || Number(pos.token_quantity ?? 0) < 0) {
        addFinding(
          "critical",
          "POSITION_STATE_MISMATCH",
          pos.id,
          `Open position ${pos.id} has negative remaining size or token quantity.`,
          { positionId: pos.id, sizeSol: Number(pos.size_sol) },
        );
      }
      if (pos.closed_at !== null) {
        addFinding(
          "warn",
          "POSITION_STATE_MISMATCH",
          pos.id,
          `Open position ${pos.id} unexpectedly has a non-null closed_at timestamp.`,
          { positionId: pos.id, closedAt: pos.closed_at },
        );
      }
      if (
        pos.initial_size_sol !== undefined &&
        pos.initial_size_sol !== null &&
        Number(pos.size_sol) > Number(pos.initial_size_sol) + 1e-6
      ) {
        addFinding(
          "warn",
          "PARTIAL_EXIT_MISMATCH",
          pos.id,
          `Open position ${pos.id} remaining size (${pos.size_sol}) exceeds initial_size_sol (${pos.initial_size_sol}).`,
          {
            positionId: pos.id,
            sizeSol: Number(pos.size_sol),
            initialSizeSol: Number(pos.initial_size_sol),
          },
        );
      }
      const entry = Number(pos.entry_price_sol ?? 0);
      const curr = Number(pos.current_price_sol ?? entry);
      if (entry > 0) {
        directUnrealizedPnlSol += Number(pos.size_sol) * ((curr - entry) / entry);
      }
    } else if (pos.status === "closed") {
      closedCount += 1;
      if (!pos.closed_at) {
        addFinding(
          "warn",
          "POSITION_STATE_MISMATCH",
          pos.id,
          `Closed position ${pos.id} is missing closed_at timestamp.`,
          { positionId: pos.id },
        );
      }
      directRealizedPnlSol += Number(pos.realized_pnl_sol ?? 0);
    }
  }

  // 4. Cross-check realized PnL against Phase 6 Analytics summary
  const analytics = computePaperPerformanceAnalytics(input.positions, { timeframe: "ALL" });
  const realizedDiff = Math.abs(round(directRealizedPnlSol, 6) - round(analytics.realizedPnlSol, 6));
  if (realizedDiff > 0.0001) {
    addFinding(
      "critical",
      "PNL_ANALYTICS_MISMATCH",
      "analytics_summary",
      `Sum of closed positions realized PnL (${directRealizedPnlSol.toFixed(6)} SOL) differs from analytics summary (${analytics.realizedPnlSol.toFixed(6)} SOL).`,
      {
        directRealizedPnlSol: round(directRealizedPnlSol, 6),
        analyticsRealizedPnlSol: round(analytics.realizedPnlSol, 6),
        diffSol: round(realizedDiff, 6),
      },
    );
  }

  return {
    executionMode: "PAPER",
    status: findings.length === 0 ? "CONSISTENT" : "INCONSISTENCIES_DETECTED",
    checkedEventsCount: input.events.length,
    checkedSignalsCount: input.signals.length,
    checkedOrdersCount: input.orders.length,
    checkedPositionsCount: input.positions.length,
    inconsistencyCount: findings.length,
    findings,
    summary: {
      openPositionsCount: openCount,
      closedPositionsCount: closedCount,
      totalRealizedPnlSol: round(directRealizedPnlSol, 6),
      analyticsRealizedPnlSol: round(analytics.realizedPnlSol, 6),
      totalUnrealizedPnlSol: round(directUnrealizedPnlSol, 6),
      historicalRecordsMutated: false,
    },
    checkedAt: nowIso,
  };
}
