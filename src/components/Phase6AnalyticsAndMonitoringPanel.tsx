import { useMemo, useState } from "react";
import {
  computePaperPerformanceAnalytics,
  formatHoldingDuration,
  type AnalyticsTimeframe,
  type TraderAnalyticsReport,
} from "../modules/analytics";
import type {
  BotPositionRow,
  Phase5SchemaVerificationReport,
} from "../modules/database";
import {
  NOTIFICATION_CATEGORY_META,
  type BotNotificationItem,
  type NotificationCategory,
} from "../modules/notifications";
import type {
  ProviderHealthHistoryPoint,
  ReliabilitySummarySnapshot,
  SystemIncidentRecord,
  WorkerHeartbeatRecord,
} from "../modules/reliability";

interface Phase6PanelProps {
  mode: "statistics" | "system" | "logs";
  persistedPositions: BotPositionRow[];
  startingCapitalSol: number;
  traderAnalytics: TraderAnalyticsReport[];
  reliabilitySummary: ReliabilitySummarySnapshot;
  incidents: SystemIncidentRecord[];
  healthHistory: ProviderHealthHistoryPoint[];
  heartbeats: WorkerHeartbeatRecord[];
  notifications: BotNotificationItem[];
  phase5SchemaReport: Phase5SchemaVerificationReport | null;
  onMarkNotificationRead?: (id: string) => void;
  onMarkAllNotificationsRead?: () => void;
}

function fmtSol(val: number | null, signed = false): string {
  if (val === null || !Number.isFinite(val)) return "N/A";
  const prefix = signed && val > 0 ? "+" : "";
  return `${prefix}${val.toFixed(4)} SOL`;
}

function fmtPct(val: number | null, signed = false): string {
  if (val === null || !Number.isFinite(val)) return "N/A";
  const prefix = signed && val > 0 ? "+" : "";
  return `${prefix}${val.toFixed(2)}%`;
}

function fmtUptime(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ${seconds % 60}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

export function Phase6AnalyticsAndMonitoringPanel({
  mode,
  persistedPositions,
  startingCapitalSol,
  traderAnalytics,
  reliabilitySummary,
  incidents,
  healthHistory,
  heartbeats,
  notifications,
  phase5SchemaReport,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
}: Phase6PanelProps) {
  const [timeframe, setTimeframe] = useState<AnalyticsTimeframe>("ALL");
  const [notifFilter, setNotifFilter] = useState<NotificationCategory | "all">("all");

  const paperAnalytics = useMemo(
    () =>
      computePaperPerformanceAnalytics(persistedPositions, {
        timeframe,
        startingCapitalSol,
      }),
    [persistedPositions, timeframe, startingCapitalSol],
  );

  const filteredNotifications = useMemo(
    () =>
      notifFilter === "all"
        ? notifications
        : notifications.filter((n) => n.category === notifFilter),
    [notifications, notifFilter],
  );

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications],
  );

  if (mode === "statistics") {
    const curve = paperAnalytics.equityCurve;
    const minEq = curve.length > 0 ? Math.min(...curve.map((c) => c.equitySol)) : 0;
    const maxEq = curve.length > 0 ? Math.max(...curve.map((c) => c.equitySol)) : 1;
    const span = Math.max(0.0001, maxEq - minEq);
    const svgPoints = curve
      .map((pt, idx) => {
        const x = curve.length === 1 ? 150 : (idx / (curve.length - 1)) * 300;
        const y = 70 - ((pt.equitySol - minEq) / span) * 56;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

    return (
      <div className="space-y-4">
        {/* Paper-Trading Performance Summary */}
        <div className="favelo-card rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-white">
                  Paper-Trading Performance Analytics
                </h3>
                <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-cyan-300">
                  PAPER · SIMULATED
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Computed strictly from persisted paper positions. Zero invented numbers.
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg border border-slate-700/70 bg-slate-900/70 p-0.5 text-[11px]">
              {(["24H", "7D", "30D", "ALL"] as AnalyticsTimeframe[]).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    timeframe === tf
                      ? "bg-cyan-500/20 text-cyan-200"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>

          {!paperAnalytics.hasSufficientData && paperAnalytics.insufficientDataReason && (
            <div className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {paperAnalytics.insufficientDataReason}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Total Paper Trades</div>
              <div className="mt-0.5 text-base font-semibold text-white">
                {paperAnalytics.totalPaperTrades}
              </div>
              <div className="text-[10px] text-slate-500">
                {paperAnalytics.openPositionsCount} open · {paperAnalytics.closedPositionsCount} closed
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Win Rate (Closed)</div>
              <div className="mt-0.5 text-base font-semibold text-white">
                {fmtPct(paperAnalytics.winRatePct)}
              </div>
              <div className="text-[10px] text-slate-500">
                {paperAnalytics.winningTradesCount}W / {paperAnalytics.losingTradesCount}L
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Realized Paper PnL</div>
              <div
                className={`mt-0.5 text-base font-semibold ${
                  paperAnalytics.realizedPnlSol > 0
                    ? "text-emerald-400"
                    : paperAnalytics.realizedPnlSol < 0
                      ? "text-rose-400"
                      : "text-slate-200"
                }`}
              >
                {fmtSol(paperAnalytics.realizedPnlSol, true)}
              </div>
              <div className="text-[10px] text-slate-500">
                Unrealized: {fmtSol(paperAnalytics.unrealizedPnlSol, true)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Profit Factor</div>
              <div className="mt-0.5 text-base font-semibold text-white">
                {paperAnalytics.profitFactor !== null
                  ? paperAnalytics.profitFactor.toFixed(2)
                  : "N/A"}
              </div>
              <div className="text-[10px] text-slate-500">
                Max DD: {fmtPct(paperAnalytics.maxDrawdownPct)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Avg Profit / Loss</div>
              <div className="mt-0.5 text-xs font-medium text-emerald-300">
                {fmtSol(paperAnalytics.averageProfitSol, true)}
              </div>
              <div className="text-xs font-medium text-rose-300">
                {fmtSol(paperAnalytics.averageLossSol, true)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Avg Holding Time</div>
              <div className="mt-0.5 text-base font-semibold text-white">
                {formatHoldingDuration(paperAnalytics.averageHoldingTimeMs)}
              </div>
              <div className="text-[10px] text-slate-500">Closed paper positions</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 sm:col-span-2">
              <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                <span>Simulated Equity Curve ({timeframe})</span>
                <span>{curve.length} closed pts</span>
              </div>
              {curve.length > 0 ? (
                <svg viewBox="0 0 300 78" className="h-12 w-full overflow-visible">
                  <polyline
                    fill="none"
                    stroke="#22d3ee"
                    strokeWidth="2"
                    points={svgPoints}
                  />
                </svg>
              ) : (
                <div className="flex h-12 items-center text-xs text-slate-500">
                  N/A — close at least 1 paper position to plot equity curve.
                </div>
              )}
            </div>
          </div>

          {/* Breakdown by Token */}
          {paperAnalytics.byToken.length > 0 && (
            <div className="mt-4">
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Paper Performance by Token
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                    <tr>
                      <th className="py-1.5 pr-3">Token</th>
                      <th className="py-1.5 pr-3">Trades</th>
                      <th className="py-1.5 pr-3">Win Rate</th>
                      <th className="py-1.5 pr-3">Realized (PAPER)</th>
                      <th className="py-1.5">Unrealized (PAPER)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-slate-200">
                    {paperAnalytics.byToken.slice(0, 8).map((tok) => (
                      <tr key={tok.tokenMint}>
                        <td className="py-1.5 pr-3 font-medium">{tok.tokenSymbol}</td>
                        <td className="py-1.5 pr-3 text-slate-400">
                          {tok.totalTrades} ({tok.openCount}O/{tok.closedCount}C)
                        </td>
                        <td className="py-1.5 pr-3">{fmtPct(tok.winRatePct)}</td>
                        <td
                          className={`py-1.5 pr-3 ${
                            tok.realizedPnlSol > 0
                              ? "text-emerald-400"
                              : tok.realizedPnlSol < 0
                                ? "text-rose-400"
                                : "text-slate-300"
                          }`}
                        >
                          {fmtSol(tok.realizedPnlSol, true)}
                        </td>
                        <td className="py-1.5 text-slate-300">
                          {fmtSol(tok.unrealizedPnlSol, true)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Trader Performance Analytics: Original Wallet vs Simulated Copy */}
        <div className="favelo-card rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Monitored Trader Analytics — Wallet History vs Simulated Copy
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Original wallet historical metrics are kept strictly separate from Favelo Bot&apos;s
                simulated <span className="text-cyan-300">PAPER</span> copy performance.
              </p>
            </div>
          </div>

          {traderAnalytics.length === 0 ? (
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
              No monitored traders persisted yet. Sign in and track a Solana wallet to collect
              trader analytics.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                  <tr>
                    <th className="py-1.5 pr-3">Trader</th>
                    <th className="py-1.5 pr-3">Detected / Signals</th>
                    <th className="py-1.5 pr-3">Wallet History (On-Chain)</th>
                    <th className="py-1.5 pr-3">Copy Perf (PAPER)</th>
                    <th className="py-1.5 pr-3">Risk Share</th>
                    <th className="py-1.5">Top Rejection</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-200">
                  {traderAnalytics.map((t) => (
                    <tr key={t.traderId}>
                      <td className="py-2 pr-3 font-medium text-white">{t.traderName}</td>
                      <td className="py-2 pr-3 text-slate-300">
                        <div>{t.detectedTransactions} txs</div>
                        <div className="text-[10px] text-slate-400">
                          {t.acceptedCopySignals} acc · {t.rejectedCopySignals} rej
                        </div>
                      </td>
                      <td className="py-2 pr-3">
                        {t.originalWalletPerformance ? (
                          <div>
                            <div className="text-slate-200">
                              {fmtPct(t.originalWalletPerformance.realizedPnlPct, true)} (
                              {t.originalWalletPerformance.windowLabel})
                            </div>
                            <div className="text-[10px] text-slate-400">
                              WR {fmtPct(t.originalWalletPerformance.winratePct)} ·{" "}
                              {t.originalWalletPerformance.totalTrades} trades
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-500">N/A</span>
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        <div
                          className={
                            t.simulatedCopyPerformance.realizedPaperPnlSol > 0
                              ? "text-emerald-400"
                              : t.simulatedCopyPerformance.realizedPaperPnlSol < 0
                                ? "text-rose-400"
                                : "text-slate-300"
                          }
                        >
                          {fmtSol(t.simulatedCopyPerformance.realizedPaperPnlSol, true)}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          WR {fmtPct(t.simulatedCopyPerformance.winRatePct)} · Avg{" "}
                          {fmtPct(t.simulatedCopyPerformance.averageReturnPct, true)}
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-slate-300">
                        {fmtPct(t.simulatedCopyPerformance.riskContributionPct)}
                      </td>
                      <td className="py-2 text-[11px] text-slate-400">
                        {t.rejectionReasons[0]
                          ? `${t.rejectionReasons[0].reason} (${t.rejectionReasons[0].count})`
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (mode === "system") {
    return (
      <div className="space-y-4">
        {/* Operational Reliability & Hosting Transparency */}
        <div className="favelo-card rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Operational Reliability, Heartbeats &amp; Circuit Breakers
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                €0/month free-tier hosting: Cloudflare Workers are request-driven (not a 24x7
                daemon). Checkpoints resume safely after idle gaps.
              </p>
            </div>
            {reliabilitySummary.shouldPauseNewEntries && (
              <span className="rounded bg-rose-500/20 px-2 py-0.5 text-[11px] font-semibold text-rose-300">
                New Paper Entries Paused (Critical Outage)
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Session Uptime</div>
              <div className="mt-0.5 text-base font-semibold text-white">
                {fmtUptime(reliabilitySummary.uptimeSeconds)}
              </div>
              <div className="text-[10px] text-slate-500">
                Missed cycles: {reliabilitySummary.missedCyclesDetected}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Failed Req / Retries</div>
              <div className="mt-0.5 text-base font-semibold text-white">
                {reliabilitySummary.failedRequestsTotal} / {reliabilitySummary.retriesTotal}
              </div>
              <div className="text-[10px] text-slate-500">Bounded exponential backoff</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Incidents</div>
              <div className="mt-0.5 text-base font-semibold text-white">
                {reliabilitySummary.openIncidentsCount} open
              </div>
              <div className="text-[10px] text-emerald-400">
                {reliabilitySummary.recoveredIncidentsCount} recovered
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Last Heartbeat</div>
              <div className="mt-0.5 text-xs font-semibold text-white">
                {reliabilitySummary.lastHeartbeatAt
                  ? reliabilitySummary.lastHeartbeatAt.slice(11, 19) + " UTC"
                  : "Waiting"}
              </div>
              <div className="text-[10px] text-slate-500">
                {heartbeats.length} cycle{heartbeats.length === 1 ? "" : "s"} recorded
              </div>
            </div>
          </div>

          {/* Per-Provider Circuit Breakers */}
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              Object.entries(reliabilitySummary.circuitBreakers) as Array<
                [string, ReliabilitySummarySnapshot["circuitBreakers"]["solana-rpc"]]
              >
            ).map(([name, cb]) => (
              <div
                key={name}
                className="rounded-lg border border-slate-800 bg-slate-950/50 px-2.5 py-2 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-200">{name}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      cb.state === "CLOSED"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : cb.state === "HALF_OPEN"
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-rose-500/20 text-rose-300"
                    }`}
                  >
                    {cb.state}
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-slate-400">
                  {cb.totalSuccesses} ok · {cb.totalFailures} fail
                </div>
              </div>
            ))}
          </div>

          {/* Phase 5 Schema Verification */}
          {phase5SchemaReport && (
            <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-200">
                  Phase 5 Database Schema Verification (0007)
                </span>
                <span
                  className={
                    phase5SchemaReport.allPresent ? "text-emerald-400" : "text-amber-300"
                  }
                >
                  {phase5SchemaReport.allPresent ? "All Tables Verified" : "Migration Needed"}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                {phase5SchemaReport.tables.map((t) => (
                  <div key={t.table} className="text-[11px] text-slate-400">
                    <span className={t.ok ? "text-emerald-400" : "text-rose-400"}>
                      {t.ok ? "✓" : "✗"}
                    </span>{" "}
                    <span className="font-mono text-slate-200">{t.table}</span> — {t.detail}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Recent Incidents & Recovery Events */}
        <div className="favelo-card rounded-2xl p-5">
          <h3 className="mb-2 text-sm font-semibold text-white">
            Recent Incidents &amp; Recovery Events ({incidents.length})
          </h3>
          {incidents.length === 0 ? (
            <p className="text-xs text-slate-400">
              No incidents recorded in this session. Outages, circuit-breaker trips, and missed
              cycles will appear here automatically.
            </p>
          ) : (
            <div className="space-y-2">
              {incidents.slice(0, 10).map((inc) => (
                <div
                  key={inc.id}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-white">{inc.title}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        inc.status === "recovered"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : inc.severity === "critical"
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-amber-500/15 text-amber-300"
                      }`}
                    >
                      {inc.status}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">{inc.detail}</p>
                  <div className="mt-1 text-[10px] text-slate-500">
                    {inc.component} · occurred {inc.occurredAt.slice(11, 19)} UTC
                    {inc.recoveredAt ? ` · recovered ${inc.recoveredAt.slice(11, 19)} UTC` : ""}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Provider Health History */}
        {healthHistory.length > 0 && (
          <div className="favelo-card rounded-2xl p-5">
            <h3 className="mb-2 text-sm font-semibold text-white">
              Provider Health History (Latest {Math.min(12, healthHistory.length)})
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                  <tr>
                    <th className="py-1 pr-3">Time (UTC)</th>
                    <th className="py-1 pr-3">Provider</th>
                    <th className="py-1 pr-3">Status</th>
                    <th className="py-1 pr-3">Latency</th>
                    <th className="py-1">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-300">
                  {healthHistory.slice(0, 12).map((pt) => (
                    <tr key={pt.id}>
                      <td className="py-1 pr-3 font-mono text-[11px]">
                        {pt.checkedAt.slice(11, 19)}
                      </td>
                      <td className="py-1 pr-3">{pt.provider}</td>
                      <td className="py-1 pr-3">{pt.status}</td>
                      <td className="py-1 pr-3">
                        {pt.latencyMs !== null ? `${pt.latencyMs} ms` : "N/A"}
                      </td>
                      <td className="py-1 text-[11px] text-slate-400">
                        {pt.errorMessage ?? "OK"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  // mode === "logs": Zero-Cost Internal Notifications & Alerts
  return (
    <div className="favelo-card rounded-2xl p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-white">
              Internal Alerts &amp; Notifications
            </h3>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
              {unreadCount} unread · €0/mo
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Zero-cost in-app alert feed for outages, sync failures, DB errors, risk limits, paper
            entries/exits, recoveries, and STOP activation.
          </p>
        </div>
        {onMarkAllNotificationsRead && unreadCount > 0 && (
          <button
            type="button"
            onClick={onMarkAllNotificationsRead}
            className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
          >
            Mark all read
          </button>
        )}
      </div>

      <div className="mb-3 flex flex-wrap gap-1.5 text-[11px]">
        <button
          type="button"
          onClick={() => setNotifFilter("all")}
          className={`rounded-md px-2 py-0.5 ${
            notifFilter === "all"
              ? "bg-cyan-500/20 text-cyan-200"
              : "bg-slate-900/70 text-slate-400 hover:text-slate-200"
          }`}
        >
          All ({notifications.length})
        </button>
        {(Object.keys(NOTIFICATION_CATEGORY_META) as NotificationCategory[]).map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setNotifFilter(cat)}
            className={`rounded-md px-2 py-0.5 ${
              notifFilter === cat
                ? "bg-cyan-500/20 text-cyan-200"
                : "bg-slate-900/70 text-slate-400 hover:text-slate-200"
            }`}
          >
            {NOTIFICATION_CATEGORY_META[cat].shortTag}
          </button>
        ))}
      </div>

      {filteredNotifications.length === 0 ? (
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
          No notifications in this category yet.
        </div>
      ) : (
        <div className="space-y-2">
          {filteredNotifications.slice(0, 25).map((item) => (
            <div
              key={item.id}
              className={`rounded-lg border px-3 py-2 text-xs ${
                item.isRead
                  ? "border-slate-800/70 bg-slate-950/40 text-slate-400"
                  : "border-slate-700 bg-slate-900/80 text-slate-200"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                      item.severity === "critical"
                        ? "bg-rose-500/20 text-rose-300"
                        : item.severity === "warn"
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-cyan-500/15 text-cyan-300"
                    }`}
                  >
                    {NOTIFICATION_CATEGORY_META[item.category].shortTag}
                  </span>
                  <span className="font-medium text-white">{item.title}</span>
                </div>
                <div className="flex items-center gap-2 text-[10px] text-slate-500">
                  <span>{item.createdAt.slice(11, 19)} UTC</span>
                  {!item.isRead && onMarkNotificationRead && (
                    <button
                      type="button"
                      onClick={() => onMarkNotificationRead(item.id)}
                      className="text-cyan-300 hover:underline"
                    >
                      Mark read
                    </button>
                  )}
                </div>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">{item.message}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
