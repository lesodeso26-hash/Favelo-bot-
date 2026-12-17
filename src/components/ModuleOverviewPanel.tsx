import { useState } from "react";
import { ArrowLeft, CheckCircle2, Database, Lock, RefreshCw, ShieldAlert } from "lucide-react";
import type { TraderAnalyticsReport } from "../modules/analytics";
import type {
  BotPositionRow,
  DatabaseHealthReport,
  Phase5SchemaVerificationReport,
} from "../modules/database";
import { FREE_TIER_MARKET_PROVIDERS } from "../modules/market-data";
import type { BotNotificationItem } from "../modules/notifications";
import type {
  ProviderHealthHistoryPoint,
  ReliabilitySummarySnapshot,
  SystemIncidentRecord,
  WorkerHeartbeatRecord,
} from "../modules/reliability";
import type {
  DiscoveredTraderProfile,
  DiscoveryDataSource,
  WalletVerificationStatus,
} from "../modules/trader-discovery";
import { validateTrackedWalletAddress } from "../modules/wallet-tracking";
import type { PipelineOperatorStatus } from "../modules/pipeline-orchestrator";
import type {
  PaperAllocationPlan,
  RankedTraderEntry,
  StrategyValidationReport,
  TraderCopyConfig,
} from "../modules/trader-selection";
import type { ExecutionLogEntry, NavSection, RiskSettingsState } from "../types/domain";
import { Phase6AnalyticsAndMonitoringPanel } from "./Phase6AnalyticsAndMonitoringPanel";
import { Phase7TraderSelectionPanel } from "./Phase7TraderSelectionPanel";
import { Phase8OperatorControlPanel } from "./Phase8OperatorControlPanel";
import { TraderIntelligencePanel } from "./TraderIntelligencePanel";

interface ModuleOverviewPanelProps {
  section: Exclude<NavSection, "dashboard">;
  logs: ExecutionLogEntry[];
  dbHealth: DatabaseHealthReport;
  authEmail: string | null;
  discoveredTraders: DiscoveredTraderProfile[];
  watchlistSummary: {
    count: number;
    minTarget: number;
    maxCapacity: number;
    verifiedWalletsCount: number;
    unverifiedWalletsCount: number;
    withinRecommendedRange: boolean;
  };
  persistedPositions: BotPositionRow[];
  startingCapitalSol: number;
  traderAnalytics: TraderAnalyticsReport[];
  reliabilitySummary: ReliabilitySummarySnapshot;
  incidents: SystemIncidentRecord[];
  healthHistory: ProviderHealthHistoryPoint[];
  heartbeats: WorkerHeartbeatRecord[];
  notifications: BotNotificationItem[];
  phase5SchemaReport: Phase5SchemaVerificationReport | null;
  rankedTraders: RankedTraderEntry[];
  copyConfigsByTraderId: Record<string, TraderCopyConfig>;
  globalRiskSettings: RiskSettingsState;
  allocationPlan: PaperAllocationPlan;
  validationReport: StrategyValidationReport;
  operatorStatus: PipelineOperatorStatus;
  emergencyStopped: boolean;
  onUpdateTraderCopyConfig: (next: TraderCopyConfig) => void;
  onManualSyncNow: () => void;
  onManualPaperProcess: () => void;
  onRunReconciliation: () => void;
  onToggleEmergencyStop: () => void;
  onMarkNotificationRead: (id: string) => void;
  onMarkAllNotificationsRead: () => void;
  onAddDiscoveredTrader: (input: {
    displayName: string;
    publicAddress: string;
    dataSource: DiscoveryDataSource;
    walletVerificationStatus: WalletVerificationStatus;
  }) => { ok: boolean; reason?: string };
  onRemoveDiscoveredTrader: (traderId: string) => void;
  onBackToDashboard: () => void;
  onLogSecurityEvent: (msg: string) => void;
  onRefreshDatabase: () => void;
  onSignIn: (email: string, password: string) => Promise<string | null>;
  onSignOut: () => Promise<void>;
}

const SECTION_META: Record<
  Exclude<NavSection, "dashboard">,
  { title: string; modulePath: string; summary: string }
> = {
  traders: {
    title: "Trader Discovery",
    modulePath: "src/modules/trader-discovery + tracked_traders",
    summary:
      "Backed by the tracked_traders and trader_performance PostgreSQL tables. Ranks candidate Solana wallets once Phase 2 read-only ingestion is enabled.",
  },
  wallets: {
    title: "Wallet Tracking & Security",
    modulePath: "src/modules/wallet-tracking + trader_wallets",
    summary:
      "Tracks public Solana addresses only (read-only) in trader_wallets. Seed phrases and private keys are actively blocked in the frontend.",
  },
  signals: {
    title: "Signal Processing & Deduplication",
    modulePath: "src/modules/signal-processing + trader_events / copy_signals",
    summary:
      "Normalizes trader swaps into deterministic idempotency keys (source:txSignature:wallet:mint:side) backed by PostgreSQL UNIQUE constraints.",
  },
  positions: {
    title: "Position Management (Paper Mode)",
    modulePath: "src/modules/position-management + bot_positions",
    summary:
      "Persists simulated paper positions and paper sell orders in bot_positions / bot_orders with SQL CHECK (execution_mode = 'PAPER').",
  },
  risk: {
    title: "Risk Management Engine",
    modulePath: "src/modules/risk-management + risk_settings",
    summary:
      "Validates and persists per-trade risk, max position size, stop-loss, daily loss limit, max open positions, verified-token checks, and anti-scam filters.",
  },
  settings: {
    title: "System Settings & Supabase Persistence",
    modulePath: "src/config/runtime.ts + system_settings",
    summary:
      "Live trading is hard-locked OFF at UI, runtime, and PostgreSQL levels. Connect Supabase Free Tier via VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.",
  },
  logs: {
    title: "Monitoring & Execution Logs",
    modulePath: "src/modules/monitoring + execution_logs",
    summary:
      "Structured audit trail for safety guards, paper order simulations, risk changes, database health checks, and emergency STOP toggles.",
  },
  statistics: {
    title: "Paper Statistics",
    modulePath: "src/modules/dashboard + wallet_balances",
    summary:
      "Tracks persisted paper wallet balance snapshots when connected to Supabase. Temporary demo data is always explicitly labeled.",
  },
  system: {
    title: "System Architecture, Database & Adapters",
    modulePath: "src/modules/database + src/modules/adapters/{pumpfun,fomo}",
    summary:
      "Supabase PostgreSQL integration with Row Level Security, graceful outage fallback, and independent €0 free-tier provider adapters.",
  },
};

export function ModuleOverviewPanel({
  section,
  logs,
  dbHealth,
  authEmail,
  discoveredTraders,
  watchlistSummary,
  persistedPositions,
  startingCapitalSol,
  traderAnalytics,
  reliabilitySummary,
  incidents,
  healthHistory,
  heartbeats,
  notifications,
  phase5SchemaReport,
  rankedTraders,
  copyConfigsByTraderId,
  globalRiskSettings,
  allocationPlan,
  validationReport,
  operatorStatus,
  emergencyStopped,
  onUpdateTraderCopyConfig,
  onManualSyncNow,
  onManualPaperProcess,
  onRunReconciliation,
  onToggleEmergencyStop,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  onAddDiscoveredTrader,
  onRemoveDiscoveredTrader,
  onBackToDashboard,
  onLogSecurityEvent,
  onRefreshDatabase,
  onSignIn,
  onSignOut,
}: ModuleOverviewPanelProps) {
  const meta = SECTION_META[section];
  const [walletInput, setWalletInput] = useState("");
  const [validationMsg, setValidationMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [emailInput, setEmailInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const handleTestWalletValidation = (e: React.FormEvent) => {
    e.preventDefault();
    const res = validateTrackedWalletAddress(walletInput);
    if (res.valid) {
      setValidationMsg({
        ok: true,
        text: "Valid public Solana address accepted (read-only tracking ready).",
      });
    } else {
      setValidationMsg({ ok: false, text: res.error ?? "Invalid input." });
      onLogSecurityEvent(`Wallet guard rejected input: ${res.error}`);
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    const err = await onSignIn(emailInput, passwordInput);
    setAuthBusy(false);
    if (err) {
      setAuthError(err);
    } else {
      setPasswordInput("");
    }
  };

  return (
    <div className="space-y-4">
      <div className="favelo-card rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-cyan-400/25 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300">
              <span>Phase 1 Persistence Foundation</span>
              <span>·</span>
              <span>{meta.modulePath}</span>
            </div>
            <h2 className="mt-2 text-xl font-bold text-white">{meta.title}</h2>
            <p className="mt-1 max-w-3xl text-sm text-slate-300">{meta.summary}</p>
          </div>

          <button
            type="button"
            onClick={onBackToDashboard}
            className="inline-flex items-center gap-2 rounded-xl border border-cyan-400/30 bg-cyan-500/15 px-3.5 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Dashboard
          </button>
        </div>
      </div>

      {/* Phase 2 Trader Discovery & Wallet Intelligence Panel */}
      {section === "traders" && (
        <TraderIntelligencePanel
          traders={discoveredTraders}
          watchlistSummary={watchlistSummary}
          onAddTrader={onAddDiscoveredTrader}
          onRemoveTrader={onRemoveDiscoveredTrader}
        />
      )}

      {/* Supabase Connection Health & RLS Auth Card (System & Settings views) */}
      {(section === "system" || section === "settings") && (
        <div className="favelo-card rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Database className="h-4 w-4 text-cyan-400" />
              <span>Supabase PostgreSQL Connection (RLS-Scoped · €0 Free Tier)</span>
            </div>
            <button
              type="button"
              onClick={onRefreshDatabase}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:border-cyan-400/50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Re-check Health
            </button>
          </div>

          <div
            className={`mt-3 rounded-xl border px-3.5 py-2.5 text-xs ${
              dbHealth.status === "connected"
                ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                : dbHealth.status === "outage" || dbHealth.status === "security_blocked"
                  ? "border-rose-400/30 bg-rose-500/10 text-rose-200"
                  : "border-amber-400/30 bg-amber-500/10 text-amber-200"
            }`}
          >
            <div className="font-semibold uppercase tracking-wide">
              Status:{" "}
              {dbHealth.status === "unauthenticated"
                ? "Sign-in Required"
                : dbHealth.status.replace("_", " ")}
              {dbHealth.latencyMs !== null ? ` (${dbHealth.latencyMs}ms)` : ""}
            </div>
            <div className="mt-0.5 opacity-90">{dbHealth.message}</div>
          </div>

          {dbHealth.status !== "unconfigured" && dbHealth.status !== "security_blocked" && (
            <div className="mt-4 border-t border-cyan-400/10 pt-4">
              {authEmail ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-300">
                    Signed in as <strong className="text-emerald-300">{authEmail}</strong> (RLS
                    active)
                  </span>
                  <button
                    type="button"
                    onClick={() => void onSignOut()}
                    className="rounded-lg border border-rose-400/30 bg-rose-500/15 px-3 py-1.5 font-semibold text-rose-200 hover:bg-rose-500/25"
                  >
                    Sign Out
                  </button>
                </div>
              ) : (
                <form onSubmit={(e) => void handleAuthSubmit(e)} className="space-y-2.5">
                  <div className="text-xs text-slate-300">
                    Sign in with a Supabase Auth user to enable owner-scoped RLS persistence:
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="email"
                      required
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder="Email"
                      className="min-w-[200px] flex-1 rounded-xl border border-cyan-400/20 bg-slate-900/80 px-3 py-2 text-xs text-white outline-none focus:border-cyan-400"
                    />
                    <input
                      type="password"
                      required
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      placeholder="Password"
                      className="min-w-[180px] flex-1 rounded-xl border border-cyan-400/20 bg-slate-900/80 px-3 py-2 text-xs text-white outline-none focus:border-cyan-400"
                    />
                    <button
                      type="submit"
                      disabled={authBusy}
                      className="rounded-xl bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/35 disabled:opacity-60"
                    >
                      {authBusy ? "Signing in..." : "Sign In"}
                    </button>
                  </div>
                  {authError && <div className="text-xs text-rose-300">{authError}</div>}
                </form>
              )}
            </div>
          )}
        </div>
      )}

      {/* Wallet security interactive guard test */}
      {section === "wallets" && (
        <div className="favelo-card rounded-2xl p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Lock className="h-4 w-4 text-emerald-400" />
            <span>Read-Only Public Address Validator (Seed Phrase Guard)</span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Public Solana addresses are accepted for read-only tracking; 12/24-word seed phrases and
            private keys are actively blocked.
          </p>
          <form onSubmit={handleTestWalletValidation} className="mt-3 flex flex-wrap gap-2">
            <input
              type="text"
              value={walletInput}
              onChange={(e) => setWalletInput(e.target.value)}
              placeholder="Enter a public Solana address to validate..."
              className="min-w-[260px] flex-1 rounded-xl border border-cyan-400/20 bg-slate-900/80 px-3.5 py-2 text-xs text-white outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              className="rounded-xl bg-cyan-500/20 px-4 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/30"
            >
              Validate Address
            </button>
          </form>
          {validationMsg && (
            <div
              className={`mt-3 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                validationMsg.ok
                  ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                  : "border-rose-400/30 bg-rose-500/10 text-rose-300"
              }`}
            >
              {validationMsg.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <ShieldAlert className="h-4 w-4 shrink-0" />
              )}
              <span>{validationMsg.text}</span>
            </div>
          )}
        </div>
      )}

      {/* Free-tier providers table for System view */}
      {section === "system" && (
        <div className="favelo-card rounded-2xl p-5">
          <h3 className="text-sm font-semibold text-white">
            €0 Free-Tier Provider Registry (Replaceable Adapters)
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-cyan-400/10 text-slate-400">
                  <th className="pb-2 pr-3 font-medium">Provider</th>
                  <th className="pb-2 pr-3 font-medium">Free-Tier Rate Limits</th>
                  <th className="pb-2 pr-3 font-medium">Monthly Cost</th>
                  <th className="pb-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cyan-400/8">
                {FREE_TIER_MARKET_PROVIDERS.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2 pr-3 font-medium text-slate-100">{p.name}</td>
                    <td className="py-2 pr-3 text-slate-300">{p.rateLimit}</td>
                    <td className="py-2 pr-3 font-semibold text-emerald-400">
                      €{p.monthlyCostEur}
                    </td>
                    <td className="py-2 text-cyan-300">{p.phase0Status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(section === "system" || section === "traders") && (
        <Phase8OperatorControlPanel
          mode={section}
          operatorStatus={operatorStatus}
          emergencyStopped={emergencyStopped}
          onManualSyncNow={onManualSyncNow}
          onManualPaperProcess={onManualPaperProcess}
          onRunReconciliation={onRunReconciliation}
          onToggleEmergencyStop={onToggleEmergencyStop}
        />
      )}

      {(section === "traders" || section === "statistics" || section === "system") && (
        <Phase7TraderSelectionPanel
          mode={section}
          rankedTraders={rankedTraders}
          copyConfigsByTraderId={copyConfigsByTraderId}
          globalRiskSettings={globalRiskSettings}
          allocationPlan={allocationPlan}
          validationReport={validationReport}
          onUpdateTraderCopyConfig={onUpdateTraderCopyConfig}
        />
      )}

      {(section === "statistics" || section === "system" || section === "logs") && (
        <Phase6AnalyticsAndMonitoringPanel
          mode={section}
          persistedPositions={persistedPositions}
          startingCapitalSol={startingCapitalSol}
          traderAnalytics={traderAnalytics}
          reliabilitySummary={reliabilitySummary}
          incidents={incidents}
          healthHistory={healthHistory}
          heartbeats={heartbeats}
          notifications={notifications}
          phase5SchemaReport={phase5SchemaReport}
          onMarkNotificationRead={onMarkNotificationRead}
          onMarkAllNotificationsRead={onMarkAllNotificationsRead}
        />
      )}

      {/* Live execution & guard logs */}
      <div className="favelo-card rounded-2xl p-5">
        <h3 className="text-sm font-semibold text-white">Audit & Execution Logs</h3>
        <ul className="mt-3 space-y-2 text-xs">
          {logs.map((log) => (
            <li
              key={log.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-cyan-400/10 bg-slate-900/50 px-3 py-2"
            >
              <span className="text-[11px] text-slate-400 tabular-nums">{log.timestamp}</span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                  log.level === "GUARD"
                    ? "bg-amber-500/20 text-amber-300"
                    : log.level === "WARN"
                      ? "bg-rose-500/20 text-rose-300"
                      : "bg-cyan-500/20 text-cyan-300"
                }`}
              >
                {log.level}
              </span>
              <span className="font-mono text-[11px] text-cyan-300">[{log.module}]</span>
              <span className="text-slate-200">{log.message}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
