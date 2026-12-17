import { useState } from "react";
import type { PipelineOperatorStatus } from "../modules/pipeline-orchestrator";

interface Phase8OperatorControlPanelProps {
  mode: "system" | "traders";
  operatorStatus: PipelineOperatorStatus;
  emergencyStopped: boolean;
  onManualSyncNow: () => void;
  onManualPaperProcess: () => void;
  onRunReconciliation: () => void;
  onToggleEmergencyStop: () => void;
}

function syncBadgeTone(state: string): string {
  switch (state) {
    case "SYNCED":
      return "bg-emerald-500/20 text-emerald-300";
    case "PARTIAL_HISTORY":
    case "STALE":
      return "bg-amber-500/20 text-amber-300";
    case "ERROR":
      return "bg-rose-500/20 text-rose-300";
    default:
      return "bg-slate-700/70 text-slate-300";
  }
}

function engineBadgeTone(state: PipelineOperatorStatus["engineState"]): string {
  switch (state) {
    case "READY":
      return "bg-emerald-500/20 text-emerald-300";
    case "PROCESSING":
      return "bg-cyan-500/20 text-cyan-300";
    case "STOPPED":
    case "OUTAGE_PAUSED":
      return "bg-rose-500/20 text-rose-300";
  }
}

export function Phase8OperatorControlPanel({
  mode,
  operatorStatus,
  emergencyStopped,
  onManualSyncNow,
  onManualPaperProcess,
  onRunReconciliation,
  onToggleEmergencyStop,
}: Phase8OperatorControlPanelProps) {
  const [expandedTraceId, setExpandedTraceId] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      {/* Operator Controls & Engine State */}
      <div className="favelo-card rounded-2xl p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-white">
                Phase 8 End-to-End Pipeline &amp; Operator Controls
              </h3>
              <span
                className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${engineBadgeTone(operatorStatus.engineState)}`}
              >
                ENGINE: {operatorStatus.engineState}
              </span>
              <span className="rounded bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-cyan-300">
                PAPER_ONLY · €0/MO
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Bounded request-driven processing (Cloudflare Workers Free — no 24/7 daemon). Manual
              resume never bypasses global risk limits, provider health checks, or per-trader copy
              authorization.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onManualSyncNow}
              className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20"
            >
              Manual Sync Now
            </button>
            <button
              type="button"
              onClick={onManualPaperProcess}
              disabled={emergencyStopped}
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
            >
              Manual Paper Processing
            </button>
            <button
              type="button"
              onClick={onRunReconciliation}
              className="rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Run Reconciliation
            </button>
            <button
              type="button"
              onClick={onToggleEmergencyStop}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                emergencyStopped
                  ? "bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                  : "bg-rose-500/20 text-rose-200 hover:bg-rose-500/30"
              }`}
            >
              {emergencyStopped ? "Manual Resume (Checks On)" : "Emergency STOP"}
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
            <div className="text-[11px] text-slate-400">Last Successful Cycle</div>
            <div className="mt-0.5 truncate text-xs font-semibold text-white">
              {operatorStatus.lastSuccessfulCycleAt
                ? new Date(operatorStatus.lastSuccessfulCycleAt).toLocaleTimeString()
                : "Not run yet"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
            <div className="text-[11px] text-slate-400">Completed PAPER</div>
            <div className="mt-0.5 text-sm font-semibold text-emerald-300">
              {operatorStatus.completedPaperTrades}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
            <div className="text-[11px] text-slate-400">Pending Events</div>
            <div className="mt-0.5 text-sm font-semibold text-cyan-300">
              {operatorStatus.pendingEventsCount}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
            <div className="text-[11px] text-slate-400">Rejected Events</div>
            <div className="mt-0.5 text-sm font-semibold text-amber-300">
              {operatorStatus.rejectedEventsCount}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
            <div className="text-[11px] text-slate-400">Duplicates Skipped</div>
            <div className="mt-0.5 text-sm font-semibold text-slate-200">
              {operatorStatus.duplicateEventsSkipped}
            </div>
          </div>
        </div>
      </div>

      {/* Per-Wallet Synchronization Coverage */}
      <div className="favelo-card rounded-2xl p-5">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h4 className="text-sm font-semibold text-white">
              Per-Wallet Synchronization Status &amp; Data Completeness
            </h4>
            <p className="mt-0.5 text-xs text-slate-400">
              Never assumes visible transactions represent complete wallet history. Overlapping sync
              jobs per wallet are automatically blocked.
            </p>
          </div>
        </div>

        {operatorStatus.walletSyncReports.length === 0 ? (
          <p className="text-xs text-slate-400">
            No monitored wallets registered in the pipeline yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                <tr>
                  <th className="py-1.5 pr-3">Trader / Wallet</th>
                  <th className="py-1.5 pr-3">Sync State</th>
                  <th className="py-1.5 pr-3">Backfill</th>
                  <th className="py-1.5 pr-3">Events</th>
                  <th className="py-1.5">Warnings / Completeness</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-slate-200">
                {operatorStatus.walletSyncReports.map((w) => (
                  <tr key={w.walletAddress}>
                    <td className="py-2 pr-3">
                      <div className="font-medium text-white">{w.traderName}</div>
                      <div className="font-mono text-[10px] text-slate-400">
                        {w.walletAddress.slice(0, 6)}…{w.walletAddress.slice(-6)}
                      </div>
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${syncBadgeTone(w.syncState)}`}
                      >
                        {w.inFlight ? "SYNCING" : w.syncState}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-[11px]">
                      {w.backfillCompleted ? "Complete" : "Incomplete"}
                    </td>
                    <td className="py-2 pr-3 text-[11px]">{w.totalEventsIngested}</td>
                    <td className="py-2 text-[11px] text-amber-300">
                      {w.warnings.length > 0 ? w.warnings[0] : "Checkpoint fresh"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Per-Stage Pipeline Traces & Reconciliation (System view) */}
      {mode === "system" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="favelo-card rounded-2xl p-5">
            <h4 className="mb-2 text-sm font-semibold text-white">
              Per-Stage Pipeline Traces &amp; Rejection Reasons
            </h4>
            {operatorStatus.recentTraces.length === 0 ? (
              <p className="text-xs text-slate-400">
                No events processed in this session yet. Click &ldquo;Manual Paper Processing&rdquo;
                to run pending verified events through all 9 stages.
              </p>
            ) : (
              <div className="space-y-2">
                {operatorStatus.recentTraces.slice(0, 8).map((tr) => {
                  const isOpen = expandedTraceId === tr.id;
                  return (
                    <div
                      key={tr.id}
                      className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-white">
                            {tr.traderName ?? tr.walletAddress.slice(0, 8)}
                          </span>{" "}
                          <span className="text-slate-400">({tr.classification})</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              tr.finalStatus === "COMPLETED_PAPER"
                                ? "bg-emerald-500/20 text-emerald-300"
                                : tr.finalStatus === "SKIPPED_DUPLICATE"
                                  ? "bg-slate-700 text-slate-300"
                                  : "bg-amber-500/20 text-amber-300"
                            }`}
                          >
                            {tr.finalStatus}
                          </span>
                          <button
                            type="button"
                            onClick={() => setExpandedTraceId(isOpen ? null : tr.id)}
                            className="text-[10px] text-cyan-300 hover:underline"
                          >
                            {isOpen ? "Hide" : "Stages"}
                          </button>
                        </div>
                      </div>
                      {tr.rejectionReason && (
                        <div className="mt-1 text-[11px] text-amber-200">
                          {tr.failedStage ? `[${tr.failedStage}] ` : ""}
                          {tr.rejectionReason}
                        </div>
                      )}
                      {isOpen && (
                        <div className="mt-2 space-y-1 border-t border-slate-800 pt-2 text-[10px]">
                          {tr.stages.map((st, idx) => (
                            <div key={idx} className="flex items-start justify-between gap-2">
                              <span className="font-mono text-slate-300">{st.stage}</span>
                              <span
                                className={
                                  st.status === "PASSED"
                                    ? "text-emerald-300"
                                    : st.status === "FAILED"
                                      ? "text-rose-300"
                                      : "text-slate-400"
                                }
                              >
                                {st.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="favelo-card rounded-2xl p-5">
            <h4 className="mb-2 text-sm font-semibold text-white">
              Paper-Trading Reconciliation Report
            </h4>
            {!operatorStatus.lastReconciliation ? (
              <p className="text-xs text-slate-400">
                Click &ldquo;Run Reconciliation&rdquo; to audit consistency across source events,
                copy signals, paper orders, paper positions, and analytics PnL. Historical records
                are never silently mutated.
              </p>
            ) : (
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                      operatorStatus.lastReconciliation.status === "CONSISTENT"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-rose-500/20 text-rose-300"
                    }`}
                  >
                    {operatorStatus.lastReconciliation.status}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {operatorStatus.lastReconciliation.checkedPositionsCount} positions ·{" "}
                    {operatorStatus.lastReconciliation.checkedOrdersCount} orders checked
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded border border-slate-800 bg-slate-950/60 p-2">
                    <div className="text-slate-400">Realized PnL (Direct)</div>
                    <div className="font-semibold text-white">
                      {operatorStatus.lastReconciliation.summary.totalRealizedPnlSol.toFixed(4)} SOL
                    </div>
                  </div>
                  <div className="rounded border border-slate-800 bg-slate-950/60 p-2">
                    <div className="text-slate-400">Realized PnL (Analytics)</div>
                    <div className="font-semibold text-white">
                      {operatorStatus.lastReconciliation.summary.analyticsRealizedPnlSol.toFixed(4)}{" "}
                      SOL
                    </div>
                  </div>
                </div>
                {operatorStatus.lastReconciliation.findings.length > 0 && (
                  <ul className="space-y-1 text-[11px] text-rose-300">
                    {operatorStatus.lastReconciliation.findings.slice(0, 5).map((f) => (
                      <li key={f.id}>
                        • [{f.category}] {f.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
