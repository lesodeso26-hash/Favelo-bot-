import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, LayoutDashboard } from "lucide-react";
import { KpiCards } from "./components/KpiCards";
import { LiveActivityCard } from "./components/LiveActivityCard";
import { ModuleOverviewPanel } from "./components/ModuleOverviewPanel";
import { OpenPositionsCard } from "./components/OpenPositionsCard";
import { PortfolioChart } from "./components/PortfolioChart";
import { RiskManagementCard } from "./components/RiskManagementCard";
import { Sidebar } from "./components/Sidebar";
import { SystemStatusCard } from "./components/SystemStatusCard";
import { TopHeader } from "./components/TopHeader";
import { TopTokensCard } from "./components/TopTokensCard";
import { TraderRankingCard } from "./components/TraderRankingCard";
import { assertPaperTradingOnly } from "./config/runtime";
import {
  DEMO_ACTIVITY,
  DEMO_KPI_BASE,
  DEMO_OPEN_POSITIONS,
  DEMO_TOP_TOKENS,
  DEMO_TRADERS,
  INITIAL_PHASE0_LOGS,
} from "./modules/dashboard";
import { computeTraderPerformanceAnalytics } from "./modules/analytics";
import {
  FaveloDatabaseRepository,
  checkDatabaseHealth,
  getSupabaseClientInit,
  mapRiskRowToState,
  resolveSupabaseClientInit,
  type BotPositionRow,
  type DatabaseHealthReport,
  type PersistedDashboardSnapshot,
  type Phase5SchemaVerificationReport,
  type SupabaseClientInitResult,
} from "./modules/database";
import { NotificationCenter, type NotifyInput } from "./modules/notifications";
import {
  FaveloPipelineOrchestrator,
  type PipelineOperatorStatus,
} from "./modules/pipeline-orchestrator";
import { ReliabilityMonitor } from "./modules/reliability";
import {
  TraderScoringEngine,
  computePaperAllocationPlan,
  detectPerformanceChanges,
  rankMonitoredTraders,
  runChronologicalStrategyValidation,
  type HistoricalPaperTradeSample,
  type TraderCopyConfig,
} from "./modules/trader-selection";
import {
  buildSystemStatusList,
  createLogEntry,
  type Phase3ProviderTelemetry,
} from "./modules/monitoring";
import { SolanaRpcAdapter } from "./modules/adapters/solana-rpc";
import {
  TraderActivityEngine,
  persistVerifiedActivityEvents,
  type NormalizedTraderActivityEvent,
} from "./modules/trader-activity";
import type { PumpFunWalletTrade } from "./modules/adapters/pumpfun";
import {
  CopyTradingEngine,
  mapManagedPositionToUi,
} from "./modules/copy-trading";
import { calculateUnrealizedPnlSol, closePaperPosition } from "./modules/position-management";
import { DEFAULT_RISK_SETTINGS } from "./modules/risk-management";
import {
  TraderDiscoveryEngine,
  type DiscoveredTraderProfile,
  type DiscoveryDataSource,
  type WalletVerificationStatus,
} from "./modules/trader-discovery";
import type {
  ExecutionLogEntry,
  NavSection,
  PaperPosition,
  RiskSettingsState,
} from "./types/domain";

function formatUtcClock(date: Date): string {
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = date.getUTCFullYear();
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(date.getUTCMinutes()).padStart(2, "0");
  const sec = String(date.getUTCSeconds()).padStart(2, "0");
  return `${dd}.${mm}.${yyyy} ${hh}:${min}:${sec} (UTC)`;
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}

function mapDbPositionToUi(row: BotPositionRow, index: number): PaperPosition {
  const entry = Number(row.entry_price_sol);
  const current = Number(row.current_price_sol);
  const effective =
    row.status === "closed" && row.exit_price_sol ? Number(row.exit_price_sol) : current;
  const pnlPct = entry > 0 ? ((effective - entry) / entry) * 100 : 0;
  return {
    id: row.id,
    rank: index + 1,
    tokenName: row.token_name,
    symbol: row.token_symbol,
    emoji: "🪙",
    tokenMint: row.token_mint,
    entryPrice: entry,
    currentPrice: current,
    exitPrice: row.exit_price_sol !== undefined && row.exit_price_sol !== null ? Number(row.exit_price_sol) : null,
    pnlPct: Number(pnlPct.toFixed(1)),
    realizedPnlSol: Number(row.realized_pnl_sol ?? 0),
    sizeSol: Number(row.size_sol),
    initialSizeSol: Number(row.initial_size_sol ?? row.size_sol),
    tokenQuantity: Number(row.token_quantity ?? 0),
    feesPaidSol: Number(row.fees_paid_sol ?? 0),
    partialExitCount: Number(row.partial_exit_count ?? 0),
    sourceTraderName: row.source_trader_name ?? null,
    sourceWalletAddress: row.source_wallet_address ?? null,
    sourceTxSignature: row.source_tx_signature ?? null,
    closeReason: row.close_reason ?? null,
    positionState: row.status,
    status: pnlPct >= 0 ? "Profit" : "Loss",
    openedAt: row.opened_at.slice(11, 19) + " UTC",
    closedAt: row.closed_at ? row.closed_at.slice(11, 19) + " UTC" : null,
    isSimulated: true,
    isDemo: false,
  };
}

export default function App() {
  // Enforce PAPER TRADING ONLY lock on render
  assertPaperTradingOnly();

  const [supabaseInit, setSupabaseInit] = useState<SupabaseClientInitResult>(() =>
    getSupabaseClientInit(),
  );

  // Resolve Worker-injected public Supabase config when build-time Vite env vars are absent
  useEffect(() => {
    if (supabaseInit.status !== "unconfigured") {
      return;
    }
    let active = true;
    void resolveSupabaseClientInit().then((resolved) => {
      if (!active) return;
      if (resolved.status !== "unconfigured") {
        setSupabaseInit(resolved);
      }
    });
    return () => {
      active = false;
    };
  }, [supabaseInit.status]);

  const [activeSection, setActiveSection] = useState<NavSection>("dashboard");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [emergencyStopped, setEmergencyStopped] = useState(false);
  const [positions, setPositions] = useState<PaperPosition[]>(DEMO_OPEN_POSITIONS);
  const [closedPositions, setClosedPositions] = useState<PaperPosition[]>([]);
  const [positionsSource, setPositionsSource] = useState<"demo" | "persisted">("demo");
  const [realizedPnlSol, setRealizedPnlSol] = useState<number>(DEMO_KPI_BASE.realizedPnlSol);
  const [availableCapitalSol, setAvailableCapitalSol] = useState<number>(
    DEMO_KPI_BASE.availableCapitalSol,
  );
  const [riskSettings, setRiskSettings] = useState<RiskSettingsState>(DEFAULT_RISK_SETTINGS);
  const [riskSaveState, setRiskSaveState] = useState<"local" | "saving" | "saved" | "error">(
    "local",
  );
  const [logs, setLogs] = useState<ExecutionLogEntry[]>(INITIAL_PHASE0_LOGS);
  const [now, setNow] = useState<Date>(() => new Date());
  const [uptimeSeconds, setUptimeSeconds] = useState(0);

  // Phase 1 Database & Auth state
  const [authUserId, setAuthUserId] = useState<string | null>(null);
  const [authEmail, setAuthEmail] = useState<string | null>(null);
  const [dbLoading, setDbLoading] = useState<boolean>(supabaseInit.status === "ready");
  const [dbErrorBanner, setDbErrorBanner] = useState<string | null>(null);
  const [dbHealth, setDbHealth] = useState<DatabaseHealthReport>(() => ({
    status: supabaseInit.status === "ready" ? "connecting" : supabaseInit.status,
    message:
      supabaseInit.reason ??
      "Checking Supabase PostgreSQL connection...",
    latencyMs: null,
    checkedAt: new Date().toISOString(),
  }));

  const riskDebounceRef = useRef<number | null>(null);
  const persistedWalletIdsRef = useRef<Map<string, string>>(new Map());
  const discoveryEngineRef = useRef<TraderDiscoveryEngine>(new TraderDiscoveryEngine());
  const copyEngineRef = useRef<CopyTradingEngine>(
    new CopyTradingEngine({ startingCapitalSol: DEMO_KPI_BASE.availableCapitalSol }),
  );
  const solanaRpcRef = useRef<SolanaRpcAdapter | null>(null);
  const activityEngineRef = useRef<TraderActivityEngine | null>(null);
  const getSolanaRpc = useCallback(() => {
    if (!solanaRpcRef.current) {
      solanaRpcRef.current = new SolanaRpcAdapter({
        endpoint: "/api/solana/rpc",
        defaultCommitment: "finalized",
      });
    }
    return solanaRpcRef.current;
  }, []);
  const getActivityEngine = useCallback(() => {
    if (!activityEngineRef.current) {
      activityEngineRef.current = new TraderActivityEngine(getSolanaRpc());
    }
    return activityEngineRef.current;
  }, [getSolanaRpc]);
  const [discoveredTraders, setDiscoveredTraders] = useState<DiscoveredTraderProfile[]>([]);
  const [realActivityEvents, setRealActivityEvents] = useState<NormalizedTraderActivityEvent[]>([]);
  const [providerTelemetry, setProviderTelemetry] = useState<Phase3ProviderTelemetry>({
    pumpfunStatus: "NOT_CONFIGURED",
    pumpfunRateLimitRemaining: null,
    pumpfunLastSyncAt: null,
    fomoStatus: "DISABLED",
    fomoLastSyncAt: null,
    solanaRpcStatus: "NOT_CONFIGURED",
    solanaRpcLatencyMs: null,
    solanaIsPublicDev: true,
    lastSuccessfulSyncAt: null,
    monitoredTradersCount: 0,
    successfulSyncs: 0,
    failedSyncs: 0,
    avgDetectionDelayMs: null,
  });

  const watchlistSummary = useMemo(() => {
    let verifiedWalletsCount = 0;
    let unverifiedWalletsCount = 0;
    for (const trader of discoveredTraders) {
      for (const wallet of trader.wallets) {
        if (wallet.verificationStatus === "verified") verifiedWalletsCount++;
        else unverifiedWalletsCount++;
      }
    }
    const count = discoveredTraders.length;
    return {
      count,
      minTarget: 20,
      maxCapacity: 50,
      verifiedWalletsCount,
      unverifiedWalletsCount,
      withinRecommendedRange: count >= 20 && count <= 50,
    };
  }, [discoveredTraders]);

  const [persistedSnapshot, setPersistedSnapshot] = useState<PersistedDashboardSnapshot | null>(null);
  const [persistedClosedRows, setPersistedClosedRows] = useState<BotPositionRow[]>([]);
  const [phase5SchemaReport, setPhase5SchemaReport] =
    useState<Phase5SchemaVerificationReport | null>(null);
  const [copyConfigsByTraderId, setCopyConfigsByTraderId] = useState<
    Record<string, TraderCopyConfig>
  >({});
  const orchestratorRef = useRef<FaveloPipelineOrchestrator | null>(null);
  const [operatorStatus, setOperatorStatus] = useState<PipelineOperatorStatus>({
    engineState: "READY",
    tradingMode: "PAPER_ONLY",
    lastSuccessfulCycleAt: null,
    totalProcessedEvents: 0,
    completedPaperTrades: 0,
    pendingEventsCount: 0,
    rejectedEventsCount: 0,
    duplicateEventsSkipped: 0,
    outageBlockedCount: 0,
    minTraderConfidenceRequired: "MEDIUM",
    walletSyncReports: [],
    recentTraces: [],
    lastReconciliation: null,
  });

  const reliabilityMonitorRef = useRef(new ReliabilityMonitor({ expectedIntervalMs: 60_000 }));
  const notificationCenterRef = useRef(new NotificationCenter());

  const [reliabilitySummary, setReliabilitySummary] = useState(() =>
    new ReliabilityMonitor({ expectedIntervalMs: 60_000 }).getSummary(),
  );
  const [phase6Incidents, setPhase6Incidents] = useState<
    ReturnType<ReliabilityMonitor["getIncidents"]>
  >([]);
  const [phase6HealthHistory, setPhase6HealthHistory] = useState<
    ReturnType<ReliabilityMonitor["getHealthHistory"]>
  >([]);
  const [phase6Heartbeats, setPhase6Heartbeats] = useState<
    ReturnType<ReliabilityMonitor["getHeartbeats"]>
  >([]);
  const [phase6Notifications, setPhase6Notifications] = useState<
    ReturnType<NotificationCenter["getAll"]>
  >([]);
  const [copyAuditTrail, setCopyAuditTrail] = useState<
    ReturnType<CopyTradingEngine["getAuditTrail"]>
  >([]);

  const syncPhase6State = useCallback(() => {
    setReliabilitySummary(reliabilityMonitorRef.current.getSummary());
    setPhase6Incidents(reliabilityMonitorRef.current.getIncidents());
    setPhase6HealthHistory(reliabilityMonitorRef.current.getHealthHistory());
    setPhase6Heartbeats(reliabilityMonitorRef.current.getHeartbeats());
    setPhase6Notifications(notificationCenterRef.current.getAll());
    setCopyAuditTrail(copyEngineRef.current.getAuditTrail());
  }, []);

  const repository = useMemo(
    () => new FaveloDatabaseRepository(supabaseInit.client, authUserId),
    [supabaseInit.client, authUserId],
  );

  const emitNotification = useCallback(
    (input: NotifyInput) => {
      const created = notificationCenterRef.current.notify(input);
      if (created) {
        syncPhase6State();
        if (supabaseInit.client && authUserId) {
          void repository.recordNotification({
            category: created.category,
            severity: created.severity,
            title: created.title,
            message: created.message,
            metadata: created.metadata,
          });
        }
      }
    },
    [authUserId, repository, supabaseInit.client, syncPhase6State],
  );

  const appendLog = useCallback(
    (level: ExecutionLogEntry["level"], moduleName: string, message: string) => {
      setLogs((prev) => [createLogEntry(level, moduleName, message), ...prev].slice(0, 40));
      if (supabaseInit.client && authUserId) {
        void repository.appendExecutionLog({ level, moduleName, message });
      }
    },
    [authUserId, repository, supabaseInit.client],
  );

  const syncWithDatabase = useCallback(
    async (userId: string | null) => {
      setDbLoading(true);
      setDbErrorBanner(null);

      const health = await checkDatabaseHealth(supabaseInit, userId);
      setDbHealth(health);

      const dbProbe = reliabilityMonitorRef.current.recordProviderProbe({
        provider: "supabase",
        status:
          health.status === "connected"
            ? "CONNECTED"
            : health.status === "outage" || health.status === "security_blocked"
              ? "ERROR"
              : "NOT_CONFIGURED",
        latencyMs: health.latencyMs,
        errorMessage: health.status === "connected" ? null : health.message,
      });
      if (dbProbe.openedIncident) {
        emitNotification({
          category: "db_error",
          severity: "critical",
          title: dbProbe.openedIncident.title,
          message: dbProbe.openedIncident.detail,
          cooldownMs: 30_000,
        });
      } else if (dbProbe.recoveredIncidents.length > 0) {
        emitNotification({
          category: "system_recovery",
          severity: "info",
          title: "Supabase Database Recovered",
          message: "Database connectivity restored and persisted state resumed.",
          cooldownMs: 15_000,
        });
      }
      syncPhase6State();

      if (health.status === "security_blocked" || health.status === "outage") {
        setDbErrorBanner(health.message);
        setPositionsSource("demo");
        setDbLoading(false);
        return;
      }

      if (health.status !== "connected" || !userId) {
        setPositionsSource("demo");
        setRiskSaveState("local");
        setDbLoading(false);
        return;
      }

      const repo = new FaveloDatabaseRepository(supabaseInit.client, userId);
      const snapshot = await repo.loadDashboardSnapshot();
      if (!snapshot.ok) {
        setDbErrorBanner(snapshot.error.message);
        setDbHealth({
          status: "outage",
          message: snapshot.error.message,
          latencyMs: health.latencyMs,
          checkedAt: new Date().toISOString(),
        });
        setPositionsSource("demo");
        setDbLoading(false);
        return;
      }

      const data = snapshot.data;
      setPersistedSnapshot(data);
      const walletMap = new Map<string, string>();
      for (const w of data.wallets) {
        walletMap.set(w.public_address, w.id);
      }
      persistedWalletIdsRef.current = walletMap;
      if (data.riskSettings) {
        setRiskSettings(mapRiskRowToState(data.riskSettings));
        setRiskSaveState("saved");
      }
      if (data.systemSettings) {
        setEmergencyStopped(Boolean(data.systemSettings.emergency_stop_active));
      }
      if (data.latestBalance) {
        setAvailableCapitalSol(Number(data.latestBalance.available_sol));
        setRealizedPnlSol(Number(data.latestBalance.realized_pnl_sol));
      }
      if (data.positions.length > 0) {
        setPositions(data.positions.map(mapDbPositionToUi));
        setPositionsSource("persisted");
      } else {
        setPositions([]);
        setPositionsSource("persisted");
      }

      // Phase 5: Restore closed paper positions & hydrate CopyTradingEngine (including STOP state)
      const closedRes = await repo.listClosedPaperPositions(50);
      const closedRows = closedRes.ok ? closedRes.data : [];
      setPersistedClosedRows(closedRows);
      setClosedPositions(closedRows.map(mapDbPositionToUi));

      // Phase 6: Verify Phase 5 schema columns under authenticated RLS & hydrate notifications
      const schemaRes = await repo.verifyPhase5Schema();
      if (schemaRes.ok) {
        setPhase5SchemaReport(schemaRes.data);
      }
      const notifRes = await repo.listNotifications(50);
      if (notifRes.ok && notifRes.data.length > 0) {
        notificationCenterRef.current.hydrate(
          notifRes.data.map((row) => ({
            id: row.id,
            category: row.category,
            severity: row.severity,
            title: row.title,
            message: row.message,
            isRead: row.is_read,
            metadata: row.metadata ?? {},
            createdAt: row.created_at,
          })),
        );
        syncPhase6State();
      }

      // Phase 7: Hydrate per-trader copy settings from Supabase
      const copySettingsRes = await repo.listTraderCopySettings();
      if (copySettingsRes.ok && copySettingsRes.data.length > 0) {
        const nextMap: Record<string, TraderCopyConfig> = {};
        for (const row of copySettingsRes.data) {
          nextMap[row.trader_id] = {
            traderId: row.trader_id,
            executionMode: "PAPER",
            copyEnabled: Boolean(row.copy_enabled),
            isPaused: Boolean(row.is_paused),
            pauseReason: row.pause_reason,
            positionSizeMultiplier: Number(row.position_size_multiplier),
            maxExposurePct: Number(row.max_exposure_pct),
            maxOpenPositions: Number(row.max_open_positions),
            maxSlippageBps: Number(row.max_slippage_bps),
            minLiquiditySol: Number(row.min_liquidity_sol),
            individualRiskLimitPct: Number(row.individual_risk_limit_pct),
            activatedByUserAt: row.activated_by_user_at,
            updatedAt: row.updated_at,
          };
        }
        setCopyConfigsByTraderId(nextMap);
        copyEngineRef.current.setTraderCopyConfigs(Object.values(nextMap));
      }

      copyEngineRef.current.setPersistence(repo);
      copyEngineRef.current.hydrateFromPersistence({
        openPositions: data.positions,
        closedPositions: closedRows,
        orders: data.orders,
        systemSettings: data.systemSettings,
        availableCapitalSol: data.latestBalance
          ? Number(data.latestBalance.available_sol)
          : undefined,
        realizedPnlSol: data.latestBalance
          ? Number(data.latestBalance.realized_pnl_sol)
          : undefined,
      });
      if (data.logs.length > 0) {
        setLogs(
          data.logs.map((row) => ({
            id: row.id,
            timestamp: row.created_at.slice(11, 19) + " UTC",
            level: row.level === "ERROR" ? "WARN" : row.level,
            module: row.module_name,
            message: row.message,
          })),
        );
      }

      setDbLoading(false);
    },
    [emitNotification, supabaseInit, syncPhase6State],
  );

  // Initial auth session check + auth state subscription + DB health & snapshot load
  useEffect(() => {
    let active = true;
    const initAuthAndDb = async () => {
      if (!supabaseInit.client) {
        await syncWithDatabase(null);
        return;
      }
      try {
        const { data } = await supabaseInit.client.auth.getSession();
        if (!active) return;
        const user = data.session?.user ?? null;
        setAuthUserId(user?.id ?? null);
        setAuthEmail(user?.email ?? null);
        await syncWithDatabase(user?.id ?? null);
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : "Failed to check Supabase session.";
        setDbErrorBanner(msg);
        setDbLoading(false);
      }
    };
    void initAuthAndDb();

    const authSub = supabaseInit.client?.auth.onAuthStateChange((_event, session) => {
      if (!active) return;
      const user = session?.user ?? null;
      setAuthUserId(user?.id ?? null);
      setAuthEmail(user?.email ?? null);
    });

    return () => {
      active = false;
      authSub?.data.subscription.unsubscribe();
    };
  }, [supabaseInit.client, syncWithDatabase]);

  // Live UTC clock & session uptime
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(new Date());
      setUptimeSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const unrealizedPnlSol = useMemo(() => calculateUnrealizedPnlSol(positions), [positions]);

  const totalWalletSol = useMemo(() => {
    if (positionsSource === "persisted") {
      const openSize = positions.reduce((sum, p) => sum + p.sizeSol, 0);
      return Math.max(0, availableCapitalSol + openSize + unrealizedPnlSol);
    }
    const baseUnrealized = calculateUnrealizedPnlSol(DEMO_OPEN_POSITIONS);
    const delta =
      realizedPnlSol - DEMO_KPI_BASE.realizedPnlSol + (unrealizedPnlSol - baseUnrealized);
    return DEMO_KPI_BASE.totalWalletSol + delta;
  }, [availableCapitalSol, positions, positionsSource, realizedPnlSol, unrealizedPnlSol]);

  // Fetch honest server-side provider health (Pump.fun, FOMO, Solana RPC) on mount
  useEffect(() => {
    let active = true;
    const probeProviders = async () => {
      try {
        const res = await fetch("/api/providers/health", {
          headers: { accept: "application/json" },
          cache: "no-store",
        });
        if (!active || !res.ok) return;
        const ct = res.headers.get("content-type") ?? "";
        if (!ct.includes("application/json")) return;
        const data = (await res.json()) as {
          pumpfun?: {
            status?: "CONNECTED" | "NOT_CONFIGURED" | "DISABLED" | "ERROR";
            rateLimitRemaining?: number | null;
            lastSuccessfulSyncAt?: string | null;
          };
          fomo?: {
            status?: "CONNECTED" | "NOT_CONFIGURED" | "DISABLED" | "ERROR";
            lastSuccessfulSyncAt?: string | null;
          };
          solanaRpc?: {
            status?: "CONNECTED" | "NOT_CONFIGURED" | "DISABLED" | "ERROR";
            isPublicDevEndpoint?: boolean;
            latencyMs?: number | null;
            lastSuccessfulSyncAt?: string | null;
            lastError?: string | null;
          };
        };
        if (!active) return;
        const solStatus = data.solanaRpc?.status ?? "ERROR";
        const pfStatus = data.pumpfun?.status ?? "NOT_CONFIGURED";
        const fomoStatus = data.fomo?.status ?? "DISABLED";

        setProviderTelemetry((prev) => ({
          ...prev,
          pumpfunStatus: pfStatus,
          pumpfunRateLimitRemaining: data.pumpfun?.rateLimitRemaining ?? null,
          pumpfunLastSyncAt: data.pumpfun?.lastSuccessfulSyncAt ?? prev.pumpfunLastSyncAt,
          fomoStatus,
          fomoLastSyncAt: data.fomo?.lastSuccessfulSyncAt ?? prev.fomoLastSyncAt,
          solanaIsPublicDev: data.solanaRpc?.isPublicDevEndpoint ?? true,
          solanaRpcStatus: solStatus,
          solanaRpcLatencyMs: data.solanaRpc?.latencyMs ?? null,
          lastSuccessfulSyncAt:
            data.solanaRpc?.lastSuccessfulSyncAt ??
            data.pumpfun?.lastSuccessfulSyncAt ??
            prev.lastSuccessfulSyncAt,
        }));

        const mon = reliabilityMonitorRef.current;
        const solProbe = mon.recordProviderProbe({
          provider: "solana-rpc",
          status: solStatus,
          latencyMs: data.solanaRpc?.latencyMs ?? null,
          errorMessage: data.solanaRpc?.lastError ?? null,
        });
        mon.recordProviderProbe({
          provider: "pumpfun",
          status: pfStatus,
          latencyMs: null,
        });
        mon.recordProviderProbe({
          provider: "fomo",
          status: fomoStatus,
          latencyMs: null,
        });
        if (solProbe.openedIncident) {
          emitNotification({
            category: "provider_outage",
            severity: "critical",
            title: solProbe.openedIncident.title,
            message: solProbe.openedIncident.detail,
            cooldownMs: 30_000,
          });
        } else if (solProbe.recoveredIncidents.length > 0) {
          emitNotification({
            category: "system_recovery",
            severity: "info",
            title: "Solana RPC Recovered",
            message: "Read-only Solana RPC connectivity restored.",
            cooldownMs: 15_000,
          });
        }
        syncPhase6State();
      } catch {
        // Local dev without Worker proxy: keep honest NOT_CONFIGURED / DISABLED defaults
      }
    };
    void probeProviders();
    return () => {
      active = false;
    };
  }, [emitNotification, getSolanaRpc, syncPhase6State]);

  const systemServices = useMemo(
    () =>
      buildSystemStatusList(emergencyStopped, dbHealth, {
        ...providerTelemetry,
        monitoredTradersCount: discoveredTraders.length,
        enginePausedByOutage: providerTelemetry.solanaRpcStatus === "ERROR",
      }),
    [discoveredTraders.length, emergencyStopped, dbHealth, providerTelemetry],
  );

  const liveActivityItems = useMemo(() => {
    if (realActivityEvents.length === 0) return DEMO_ACTIVITY;
    return realActivityEvents.slice(0, 8).map((ev) => {
      const walletShort = `${ev.walletAddress.slice(0, 4)}…${ev.walletAddress.slice(-4)}`;
      const isBuy = ev.classification === "BUY";
      return {
        id: `${ev.walletAddress}:${ev.txSignature}`,
        idempotencyKey: `${ev.primarySource}:${ev.walletAddress}:${ev.txSignature}`,
        traderName: walletShort,
        walletShort,
        avatarEmoji: isBuy ? "🟢" : ev.classification === "UNKNOWN" ? "⚪" : "🔴",
        avatarBg: isBuy
          ? "from-emerald-500/30 to-cyan-500/20"
          : "from-rose-500/30 to-amber-500/20",
        side: isBuy ? ("BUY" as const) : ("SELL" as const),
        tokenSymbol: ev.tokenSymbol ?? (ev.tokenMint ? ev.tokenMint.slice(0, 6) : "UNKNOWN"),
        tokenEmoji: isBuy ? "⚡" : "🔻",
        amountLabel:
          ev.solAmount !== null ? `${ev.solAmount.toFixed(2)} SOL` : ev.classification,
        timestamp: ev.finality === "finalized" ? "Finalized" : ev.finality,
        isDemo: false,
      };
    });
  }, [realActivityEvents]);

  const handleSyncOnDemand = useCallback(async () => {
    const cycleStartedMs = Date.now();
    await syncWithDatabase(authUserId);
    const rpc = getSolanaRpc();
    const activityEngine = getActivityEngine();
    const rpcHealth = await rpc.checkHealth();
    let ingested: NormalizedTraderActivityEvent[] = [];
    let walletsSyncedCount = 0;

    if (!rpcHealth.ok) {
      const rpcProbe = reliabilityMonitorRef.current.recordProviderProbe({
        provider: "solana-rpc",
        status: "ERROR",
        latencyMs: null,
        errorMessage: rpcHealth.error?.message ?? "Solana RPC health check failed.",
      });
      if (rpcProbe.openedIncident) {
        emitNotification({
          category: "sync_failed",
          severity: "critical",
          title: "Wallet Sync Failed — Solana RPC Error",
          message: rpcProbe.openedIncident.detail,
          cooldownMs: 30_000,
        });
      }
    } else {
      reliabilityMonitorRef.current.recordProviderProbe({
        provider: "solana-rpc",
        status: "CONNECTED",
        latencyMs: rpcHealth.latencyMs ?? null,
      });
    }

    if (rpcHealth.ok && discoveredTraders.length > 0) {
      for (const trader of discoveredTraders.slice(0, 50)) {
        for (const w of trader.wallets) {
          let pumpFunTrades: PumpFunWalletTrade[] | undefined;
          if (providerTelemetry.pumpfunStatus === "CONNECTED") {
            try {
              const pfRes = await fetch(
                `/api/pumpfun/trades?address=${encodeURIComponent(w.publicAddress)}&limit=10`,
                { headers: { accept: "application/json" }, cache: "no-store" },
              );
              if (pfRes.ok) {
                const pfBody = (await pfRes.json()) as {
                  ok?: boolean;
                  data?: { trades?: PumpFunWalletTrade[] };
                };
                if (pfBody.ok && Array.isArray(pfBody.data?.trades)) {
                  pumpFunTrades = pfBody.data.trades;
                }
              }
            } catch {
              // Keep on-chain sync working even if Pump.fun proxy fails
            }
          }
          const res = await activityEngine.syncWalletIncremental(
            w.publicAddress,
            trader.id,
            { limit: 10, commitment: "finalized", pumpFunTrades },
          );
          walletsSyncedCount += 1;
          if (res.ok && res.newEvents.length > 0) {
            ingested = [...res.newEvents, ...ingested];
          }
          if (dbHealth.status === "connected" && authUserId) {
            void repository.saveWalletSyncCheckpoint(res.checkpoint);
          }
        }
      }
      if (dbHealth.status === "connected" && authUserId && ingested.length > 0) {
        void persistVerifiedActivityEvents(repository, ingested, persistedWalletIdsRef.current);
      }

      // Phase 5: Feed verified on-chain events into CopyTradingEngine (PAPER ONLY)
      const copyEngine = copyEngineRef.current;
      copyEngine.setRiskSettings(riskSettings);
      copyEngine.setEmergencyStop(emergencyStopped);
      copyEngine.setProviderHealth({
        solanaRpcHealthy: rpcHealth.ok,
        marketDataHealthy: rpcHealth.ok,
        outageReason: rpcHealth.ok ? null : (rpcHealth.error?.message ?? "Solana RPC unavailable"),
      });
      copyEngine.setMonitoredWallets(
        discoveredTraders.flatMap((t) =>
          t.wallets.map((w) => ({
            traderId: t.id,
            traderName: t.displayName,
            walletAddress: w.publicAddress,
            verified: w.verificationStatus === "verified",
            active: true,
          })),
        ),
      );

      if (ingested.length > 0) {
        const actions = await copyEngine.processEvents(ingested);
        const executed = actions.filter(
          (a) =>
            a.outcome === "EXECUTED_PAPER_BUY" ||
            a.outcome === "EXECUTED_PAPER_SELL" ||
            a.outcome === "EXECUTED_PAPER_PARTIAL_SELL",
        );
        if (executed.length > 0) {
          setPositions(copyEngine.getOpenPositions().map(mapManagedPositionToUi));
          setClosedPositions(copyEngine.getClosedPositions().map(mapManagedPositionToUi));
          const engineStatus = copyEngine.getStatus();
          setAvailableCapitalSol(engineStatus.availableCapitalSol);
          setRealizedPnlSol(engineStatus.realizedPnlSol);
          for (const act of executed) {
            appendLog("INFO", "copy-trading-engine", act.reason);
            emitNotification({
              category: act.outcome === "EXECUTED_PAPER_BUY" ? "paper_entry" : "paper_exit",
              severity: "info",
              title:
                act.outcome === "EXECUTED_PAPER_BUY"
                  ? `Paper Entry: ${act.tokenSymbol}`
                  : `Paper Exit: ${act.tokenSymbol}`,
              message: act.reason,
            });
          }
        }
        for (const rej of actions.filter(
          (a) => a.outcome === "REJECTED_RISK" || a.outcome === "REJECTED_SLIPPAGE",
        )) {
          emitNotification({
            category: "risk_limit",
            severity: "warn",
            title: `Risk Limit Rejected: ${rej.tokenSymbol}`,
            message: rej.reason,
            cooldownMs: 15_000,
          });
        }
      }
    }

    const hbRes = reliabilityMonitorRef.current.recordHeartbeat({
      status: rpcHealth.ok ? "ok" : "error",
      cycleDurationMs: Date.now() - cycleStartedMs,
      walletsSynced: walletsSyncedCount,
      eventsIngested: ingested.length,
      lastError: rpcHealth.ok ? null : (rpcHealth.error?.message ?? "RPC outage"),
    });
    if (dbHealth.status === "connected" && authUserId) {
      void repository.recordWorkerHeartbeat({
        status: hbRes.heartbeat.status,
        cycleDurationMs: hbRes.heartbeat.cycleDurationMs,
        expectedIntervalMs: hbRes.heartbeat.expectedIntervalMs,
        missedCycles: hbRes.heartbeat.missedCycles,
        walletsSynced: hbRes.heartbeat.walletsSynced,
        eventsIngested: hbRes.heartbeat.eventsIngested,
        lastError: hbRes.heartbeat.lastError,
      });
    }
    syncPhase6State();

    if (ingested.length > 0) {
      setRealActivityEvents((prev) => {
        const seen = new Set(prev.map((e) => `${e.walletAddress}:${e.txSignature}`));
        const merged = [
          ...ingested.filter((e) => !seen.has(`${e.walletAddress}:${e.txSignature}`)),
          ...prev,
        ];
        return merged.slice(0, 50);
      });
    }

    const stats = activityEngine.getTelemetry();
    setProviderTelemetry((prev) => ({
      ...prev,
      solanaRpcStatus: rpcHealth.ok ? "CONNECTED" : "ERROR",
      solanaRpcLatencyMs: rpcHealth.latencyMs ?? prev.solanaRpcLatencyMs,
      lastSuccessfulSyncAt: stats.lastSuccessfulSyncAt ?? prev.lastSuccessfulSyncAt,
      successfulSyncs: stats.successfulSyncs,
      failedSyncs: stats.failedSyncs,
      avgDetectionDelayMs: stats.avgDetectionDelayMs,
    }));
  }, [
    appendLog,
    authUserId,
    dbHealth.status,
    discoveredTraders,
    emergencyStopped,
    emitNotification,
    getActivityEngine,
    getSolanaRpc,
    providerTelemetry.pumpfunStatus,
    repository,
    riskSettings,
    syncPhase6State,
    syncWithDatabase,
  ]);

  const allPersistedPositions = useMemo(
    () => [...(persistedSnapshot?.positions ?? []), ...persistedClosedRows],
    [persistedSnapshot, persistedClosedRows],
  );

  const traderAnalytics = useMemo(() => {
    if (!persistedSnapshot) return [];
    return computeTraderPerformanceAnalytics({
      traders: persistedSnapshot.traders,
      wallets: persistedSnapshot.wallets,
      events: persistedSnapshot.events,
      signals: persistedSnapshot.signals,
      positions: allPersistedPositions,
      performance: persistedSnapshot.performance,
      engineAuditTrail: copyAuditTrail,
    });
  }, [allPersistedPositions, copyAuditTrail, persistedSnapshot]);

  const liveReliabilitySummary = useMemo(
    () => ({
      ...reliabilitySummary,
      uptimeSeconds,
    }),
    [reliabilitySummary, uptimeSeconds],
  );

  const handleMarkNotificationRead = useCallback(
    (id: string) => {
      notificationCenterRef.current.markRead(id);
      syncPhase6State();
      if (supabaseInit.client && authUserId) {
        void repository.markNotificationRead(id);
      }
    },
    [authUserId, repository, supabaseInit.client, syncPhase6State],
  );

  const handleMarkAllNotificationsRead = useCallback(() => {
    notificationCenterRef.current.markAllRead();
    syncPhase6State();
  }, [syncPhase6State]);

  const handleUpdateTraderCopyConfig = useCallback(
    (next: TraderCopyConfig) => {
      setCopyConfigsByTraderId((prev) => {
        const updated = { ...prev, [next.traderId]: next };
        copyEngineRef.current.setTraderCopyConfigs(Object.values(updated));
        return updated;
      });
      appendLog(
        "INFO",
        "trader-selection",
        `Updated PAPER copy config for trader ${next.traderId}: copyEnabled=${next.copyEnabled}, paused=${next.isPaused}, maxExposure=${next.maxExposurePct}%.`,
      );
      if (dbHealth.status === "connected" && authUserId) {
        void repository.upsertTraderCopySettings({
          traderId: next.traderId,
          copyEnabled: next.copyEnabled,
          isPaused: next.isPaused,
          pauseReason: next.pauseReason,
          positionSizeMultiplier: next.positionSizeMultiplier,
          maxExposurePct: next.maxExposurePct,
          maxOpenPositions: next.maxOpenPositions,
          maxSlippageBps: next.maxSlippageBps,
          minLiquiditySol: next.minLiquiditySol,
          individualRiskLimitPct: next.individualRiskLimitPct,
          activatedByUserAt: next.activatedByUserAt,
        });
      }
    },
    [appendLog, authUserId, dbHealth.status, repository],
  );

  const phase7Evaluation = useMemo(() => {
    const engine = new TraderScoringEngine();
    const tradersToEvaluate =
      persistedSnapshot?.traders ??
      discoveredTraders.map((t) => ({
        id: t.id,
        owner_id: authUserId ?? "local",
        display_name: t.displayName,
        status: t.status,
        notes: t.notes,
        is_demo: false,
        discovery_source: t.dataSource,
        created_at: t.discoveredAt,
        updated_at: t.discoveredAt,
      }));

    const walletsAll =
      persistedSnapshot?.wallets ??
      discoveredTraders.flatMap((t) =>
        t.wallets.map((w, idx) => ({
          id: `${t.id}_w${idx}`,
          owner_id: authUserId ?? "local",
          trader_id: t.id,
          public_address: w.publicAddress,
          chain: "solana" as const,
          label: idx === 0 ? "Primary" : null,
          is_active: true,
          last_seen_slot: 0,
          created_at: w.addedAt,
        })),
      );

    const eventsAll = persistedSnapshot?.events ?? [];
    const signalsAll = persistedSnapshot?.signals ?? [];
    const perfAll = persistedSnapshot?.performance ?? [];

    const scores = tradersToEvaluate.map((trader) =>
      engine.evaluateTrader({
        trader,
        wallets: walletsAll.filter((w) => w.trader_id === trader.id),
        events: eventsAll,
        signals: signalsAll,
        positions: allPersistedPositions,
        performance: perfAll,
        copyConfig: copyConfigsByTraderId[trader.id],
      }),
    );

    const warningsByTraderId: Record<string, ReturnType<typeof detectPerformanceChanges>> = {};
    for (const s of scores) {
      const wIds = new Set(walletsAll.filter((w) => w.trader_id === s.traderId).map((w) => w.id));
      warningsByTraderId[s.traderId] = detectPerformanceChanges(s, {
        closedPositions: persistedClosedRows.filter((p) => p.source_trader_id === s.traderId),
        events: eventsAll.filter((e) => wIds.has(e.trader_wallet_id)),
      });
    }

    const rankedTraders = rankMonitoredTraders(scores, { warningsByTraderId });
    const allocationPlan = computePaperAllocationPlan({
      scores,
      copyConfigsByTraderId,
      openPositions: persistedSnapshot?.positions ?? [],
      totalPaperCapitalSol: totalWalletSol,
      globalRiskSettings: riskSettings,
    });

    const historicalSamples: HistoricalPaperTradeSample[] = persistedClosedRows
      .filter((p) => Boolean(p.closed_at))
      .map((p) => {
        const basis = Math.max(0.0001, Number(p.initial_size_sol ?? p.size_sol ?? 1));
        return {
          id: p.id,
          traderId: p.source_trader_id ?? "unattributed",
          tokenMint: p.token_mint,
          openedAt: p.opened_at,
          closedAt: p.closed_at as string,
          sizeSol: basis,
          grossReturnPct: (Number(p.realized_pnl_sol ?? 0) / basis) * 100,
          feeSol: Number(p.fees_paid_sol ?? 0),
          slippageBps: Number(p.avg_slippage_bps ?? 0),
          liquiditySol: null,
        };
      });

    const validationReport = runChronologicalStrategyValidation(historicalSamples, {
      startingCapitalSol: DEMO_KPI_BASE.totalWalletSol,
      minLiquiditySol: riskSettings.minLiquiditySol ?? 25,
    });

    return { rankedTraders, allocationPlan, validationReport };
  }, [
    allPersistedPositions,
    authUserId,
    copyConfigsByTraderId,
    discoveredTraders,
    persistedClosedRows,
    persistedSnapshot,
    riskSettings,
    totalWalletSol,
  ]);

  // Phase 8: Keep unified pipeline orchestrator synchronized with latest state
  useEffect(() => {
    if (!orchestratorRef.current) {
      orchestratorRef.current = new FaveloPipelineOrchestrator({
        copyEngine: copyEngineRef.current,
        riskSettings,
      });
    }
    const orch = orchestratorRef.current;
    orch.setRiskSettings(riskSettings);
    orch.setGlobalStop(emergencyStopped);
    orch.setTraderCopyConfigs(Object.values(copyConfigsByTraderId));
    orch.setTraderScores(phase7Evaluation.rankedTraders.map((r) => r.score));

    const wallets =
      persistedSnapshot?.wallets.map((w) => {
        const trader = persistedSnapshot.traders.find((t) => t.id === w.trader_id);
        return {
          traderId: w.trader_id,
          traderName: trader?.display_name ?? "Tracked Trader",
          walletAddress: w.public_address,
          verified: true,
          active: w.is_active,
        };
      }) ??
      discoveredTraders.flatMap((t) =>
        t.wallets.map((w) => ({
          traderId: t.id,
          traderName: t.displayName,
          walletAddress: w.publicAddress,
          verified: true,
          active: t.status === "active",
        })),
      );
    orch.setMonitoredWallets(wallets);
    setOperatorStatus(orch.getOperatorStatus());
  }, [
    copyConfigsByTraderId,
    discoveredTraders,
    emergencyStopped,
    persistedSnapshot,
    phase7Evaluation.rankedTraders,
    riskSettings,
  ]);

  const handleRunReconciliation = useCallback(() => {
    const orch = orchestratorRef.current;
    if (!orch) return;
    const report = orch.runReconciliation({
      events: persistedSnapshot?.events ?? [],
      signals: persistedSnapshot?.signals ?? [],
      orders: persistedSnapshot?.orders ?? [],
      positions: allPersistedPositions,
    });
    setOperatorStatus(orch.getOperatorStatus());
    appendLog(
      report.status === "CONSISTENT" ? "INFO" : "WARN",
      "reconciliation",
      `Paper-trading reconciliation: ${report.status} (${report.inconsistencyCount} findings across ${report.checkedPositionsCount} positions).`,
    );
    if (dbHealth.status === "connected" && authUserId) {
      void repository.recordReconciliationReport({
        status: report.status,
        checkedEventsCount: report.checkedEventsCount,
        checkedSignalsCount: report.checkedSignalsCount,
        checkedOrdersCount: report.checkedOrdersCount,
        checkedPositionsCount: report.checkedPositionsCount,
        inconsistencyCount: report.inconsistencyCount,
        findings: report.findings,
        summary: report.summary,
      });
    }
  }, [
    allPersistedPositions,
    appendLog,
    authUserId,
    dbHealth.status,
    persistedSnapshot,
    repository,
  ]);

  const handleManualPaperProcess = useCallback(async () => {
    const orch = orchestratorRef.current;
    if (!orch) return;
    if (emergencyStopped) {
      appendLog("GUARD", "pipeline", "Manual paper processing blocked: Global Emergency STOP active.");
      return;
    }
    const pendingEvents = (persistedSnapshot?.events ?? []).map((e) => {
      const wallet = persistedSnapshot?.wallets.find((w) => w.id === e.trader_wallet_id);
      return {
        txSignature: e.tx_signature,
        traderId: wallet?.trader_id ?? "",
        walletAddress: wallet?.public_address ?? "",
        slot: Number(e.slot ?? 0),
        blockTimestamp: e.observed_at,
        detectedAt: e.detected_at ?? e.observed_at,
        detectionDelayMs: null,
        classification: e.classification ?? e.side,
        confidence: typeof e.confidence === "number" ? e.confidence : 0.9,
        classificationReason: "Persisted verified trader event",
        finality: e.finality ?? ("finalized" as const),
        tokenMint: e.token_mint,
        tokenSymbol: e.token_symbol,
        solAmount: Number(e.amount_sol),
        tokenAmount: e.token_amount !== null ? Number(e.token_amount) : null,
        partialSellPct: e.partial_sell_pct ?? null,
        sources: [e.source_adapter === "pumpfun" ? ("pumpfun" as const) : ("solana-rpc" as const)],
        primarySource: e.source_adapter === "pumpfun" ? ("pumpfun" as const) : ("solana-rpc" as const),
        discrepancies: e.discrepancies ?? [],
        providerMetadata: e.provider_metadata ?? {},
      };
    });

    const traces = await orch.processBatch(pendingEvents);
    setOperatorStatus(orch.getOperatorStatus());
    appendLog(
      "INFO",
      "pipeline",
      `Manual PAPER processing cycle completed: ${traces.length} event(s) evaluated across 9 stages.`,
    );
  }, [appendLog, emergencyStopped, persistedSnapshot]);

  const liveActivitySourceLabel =
    realActivityEvents.length > 0 ? ("REAL DATA" as const) : ("DEMO DATA" as const);

  const handleToggleEmergencyStop = () => {
    const next = !emergencyStopped;
    setEmergencyStopped(next);
    copyEngineRef.current.setEmergencyStop(next);
    emitNotification({
      category: next ? "stop_activated" : "system_recovery",
      severity: next ? "critical" : "info",
      title: next ? "Emergency STOP Activated" : "Emergency STOP Cleared",
      message: next
        ? "All new simulated paper buys are halted. Existing positions remain visible."
        : "Paper trading engine resumed by operator (live trading remains permanently locked).",
    });
    appendLog(
      next ? "WARN" : "INFO",
      "order-execution",
      next
        ? "Emergency STOP activated: all new paper buys are halted (existing positions remain visible)."
        : "Emergency STOP cleared: paper trading engine resumed (live trading remains locked).",
    );

    if (dbHealth.status === "connected" && authUserId) {
      void repository.saveSystemSettings({ emergencyStopActive: next }).then((res) => {
        if (!res.ok) {
          setDbErrorBanner(`Could not persist STOP state: ${res.error.message}`);
        }
      });
    }
  };

  const handleEmergencyPaperExitAll = () => {
    const copyEngine = copyEngineRef.current;
    copyEngine.setRiskSettings(riskSettings);
    copyEngine.setEmergencyStop(emergencyStopped);
    void copyEngine
      .executeEmergencyPaperExitAll("Operator triggered Emergency Paper Exit from dashboard")
      .then((records) => {
        if (records.length === 0) return;
        const executed = records.filter((r) => r.outcome === "EXECUTED_EMERGENCY_PAPER_EXIT");
        if (executed.length > 0) {
          setPositions(copyEngine.getOpenPositions().map(mapManagedPositionToUi));
          setClosedPositions(copyEngine.getClosedPositions().map(mapManagedPositionToUi));
          const status = copyEngine.getStatus();
          setAvailableCapitalSol(status.availableCapitalSol);
          setRealizedPnlSol(status.realizedPnlSol);
        }
        for (const rec of records) {
          appendLog("WARN", "copy-trading-engine", rec.reason);
        }
        if (executed.length > 0) {
          emitNotification({
            category: "paper_exit",
            severity: "warn",
            title: `Emergency Paper Exit (${executed.length} position${executed.length > 1 ? "s" : ""})`,
            message: `Closed ${executed.length} simulated paper position(s) while STOP was active.`,
          });
        }
      });
  };

  const handleRiskSettingsChange = (next: RiskSettingsState) => {
    setRiskSettings(next);
    if (dbHealth.status !== "connected" || !authUserId) {
      setRiskSaveState("local");
      return;
    }

    setRiskSaveState("saving");
    if (riskDebounceRef.current) {
      window.clearTimeout(riskDebounceRef.current);
    }
    riskDebounceRef.current = window.setTimeout(() => {
      void repository.saveRiskSettings(next).then((res) => {
        if (res.ok) {
          setRiskSaveState("saved");
          appendLog(
            "INFO",
            "risk-management",
            `Persisted risk settings (mode: ${next.riskMode}, max pos: ${next.maxOpenPositions}, SL: ${next.stopLossPct}%).`,
          );
        } else {
          setRiskSaveState("error");
          setDbErrorBanner(`Failed to save risk settings: ${res.error.message}`);
        }
      });
    }, 400);
  };

  const handleClosePaperPosition = (positionId: string) => {
    const { remaining, closed, realizedDeltaSol } = closePaperPosition(positions, positionId);
    if (!closed) return;

    const nextRealized = Number((realizedPnlSol + realizedDeltaSol).toFixed(2));
    const nextAvailable = Number((availableCapitalSol + closed.sizeSol + realizedDeltaSol).toFixed(2));

    setPositions(remaining);
    setClosedPositions((prev) => [
      {
        ...closed,
        rank: 1,
        exitPrice: closed.currentPrice,
        realizedPnlSol: realizedDeltaSol,
        closeReason: "manual_paper_exit",
        positionState: "closed",
        closedAt: new Date().toISOString().slice(11, 19) + " UTC",
      },
      ...prev.map((p, idx) => ({ ...p, rank: idx + 2 })),
    ]);
    setRealizedPnlSol(nextRealized);
    setAvailableCapitalSol(nextAvailable);

    appendLog(
      "INFO",
      "position-management",
      `Closed ${positionsSource === "persisted" ? "persisted" : "demo"} paper position ${closed.symbol} (${closed.sizeSol} SOL, ${realizedDeltaSol >= 0 ? "+" : ""}${realizedDeltaSol.toFixed(2)} SOL paper P/L).`,
    );

    if (dbHealth.status === "connected" && authUserId && positionsSource === "persisted") {
      void (async () => {
        const closeRes = await repository.closePaperPosition({
          positionId: closed.id,
          realizedPnlSol: realizedDeltaSol,
        });
        if (!closeRes.ok) {
          setDbErrorBanner(`Could not persist position close: ${closeRes.error.message}`);
          return;
        }
        await repository.recordPaperOrder({
          idempotencyKey: `paper_close:${closed.id}`,
          mode: "PAPER",
          side: "SELL",
          tokenMint: closed.symbol,
          tokenSymbol: closed.symbol,
          requestedSol: closed.sizeSol,
          executedPriceSol: closed.currentPrice,
          emergencyStopped,
          positionId: closed.id,
        });
        await repository.recordWalletBalance({
          totalSol: Math.max(0, totalWalletSol),
          availableSol: Math.max(0, nextAvailable),
          realizedPnlSol: nextRealized,
          unrealizedPnlSol: calculateUnrealizedPnlSol(remaining),
        });
      })();
    }
  };

  const handleResetDemoPositions = () => {
    setPositions(DEMO_OPEN_POSITIONS);
    setPositionsSource("demo");
    setRealizedPnlSol(DEMO_KPI_BASE.realizedPnlSol);
    setAvailableCapitalSol(DEMO_KPI_BASE.availableCapitalSol);
    appendLog("INFO", "dashboard", "Restored temporary demo paper positions.");
  };

  const handleAddDiscoveredTrader = (input: {
    displayName: string;
    publicAddress: string;
    dataSource: DiscoveryDataSource;
    walletVerificationStatus: WalletVerificationStatus;
  }): { ok: boolean; reason?: string } => {
    const res = discoveryEngineRef.current.addTrader(input);
    if (!res.ok || !res.trader) {
      appendLog("GUARD", "trader-discovery", `Rejected trader add: ${res.reason ?? "invalid"}`);
      return { ok: false, reason: res.reason };
    }
    setDiscoveredTraders(discoveryEngineRef.current.listTraders());
    appendLog(
      "INFO",
      "trader-discovery",
      `Added trader "${res.trader.displayName}" (${input.walletVerificationStatus} wallet, source: ${input.dataSource}).`,
    );

    if (dbHealth.status === "connected" && authUserId) {
      void (async () => {
        const traderRes = await repository.addTrackedTrader({
          displayName: input.displayName,
          discoverySource: input.dataSource,
        });
        if (traderRes.ok && traderRes.data) {
          await repository.addTraderWallet({
            traderId: traderRes.data.id,
            publicAddress: input.publicAddress,
            verificationStatus: input.walletVerificationStatus,
            verificationSource: input.dataSource,
          });
        }
      })();
    }
    return { ok: true };
  };

  const handleRemoveDiscoveredTrader = (traderId: string) => {
    const res = discoveryEngineRef.current.removeTrader(traderId);
    if (!res.ok) return;
    setDiscoveredTraders(discoveryEngineRef.current.listTraders());
    appendLog("INFO", "trader-discovery", `Removed trader "${res.trader?.displayName ?? traderId}".`);
    if (dbHealth.status === "connected" && authUserId) {
      void repository.removeTrackedTrader(traderId);
    }
  };

  const handleSignIn = async (email: string, password: string): Promise<string | null> => {
    if (!supabaseInit.client) {
      return "Supabase client is not configured.";
    }
    const { data, error } = await supabaseInit.client.auth.signInWithPassword({ email, password });
    if (error || !data.user) {
      return error?.message ?? "Sign in failed.";
    }
    setAuthUserId(data.user.id);
    setAuthEmail(data.user.email ?? email);
    await syncWithDatabase(data.user.id);
    return null;
  };

  const handleSignOut = async () => {
    if (supabaseInit.client) {
      await supabaseInit.client.auth.signOut();
    }
    setAuthUserId(null);
    setAuthEmail(null);
    setPositions(DEMO_OPEN_POSITIONS);
    setPositionsSource("demo");
    setRiskSaveState("local");
    await syncWithDatabase(null);
  };

  const riskPersistenceBadge = useMemo(() => {
    if (riskSaveState === "saving") return { label: "SAVING...", tone: "cyan" as const };
    if (riskSaveState === "saved") return { label: "DB SAVED", tone: "emerald" as const };
    if (riskSaveState === "error") return { label: "DB ERROR", tone: "rose" as const };
    return { label: "DEMO LOCAL", tone: "amber" as const };
  }, [riskSaveState]);

  return (
    <div className="flex min-h-screen flex-col">
      <TopHeader
        walletBalanceSol={totalWalletSol}
        solEurRate={DEMO_KPI_BASE.solEurRate}
        emergencyStopped={emergencyStopped}
        uptimeLabel={formatUptime(uptimeSeconds)}
        onToggleEmergencyStop={handleToggleEmergencyStop}
        onToggleMobileNav={() => setMobileNavOpen((open) => !open)}
      />

      <div className="flex flex-1">
        <Sidebar
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
        />

        <main className="flex-1 overflow-x-hidden px-4 py-4 lg:px-6">
          {/* Page Header Row */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-500/15 text-cyan-300">
                <LayoutDashboard className="h-5 w-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="font-display text-xl font-bold text-white">Dashboard</h1>
                  <span className="rounded-full border border-cyan-400/30 bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold tracking-wide text-cyan-200">
                    PAPER TRADING ONLY
                  </span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold tracking-wide ${
                      dbHealth.status === "connected"
                        ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-200"
                        : "border-amber-400/30 bg-amber-500/15 text-amber-200"
                    }`}
                  >
                    {dbHealth.status === "connected"
                      ? "SUPABASE PERSISTENCE · ACTIVE"
                      : "PHASE 1 · DEMO FALLBACK (DB NOT CONNECTED)"}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  All key metrics at a glance — live trading disabled, no real funds connected
                </p>
              </div>
            </div>

            <div className="text-right text-xs text-slate-400 tabular-nums">
              {formatUtcClock(now)}
            </div>
          </div>

          {/* Graceful Database Error / Outage Banner (only shown on outage or blocked key) */}
          {dbErrorBanner && (
            <div
              role="alert"
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-400/35 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{dbErrorBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => void syncWithDatabase(authUserId)}
                className="rounded-lg border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/30"
              >
                Retry DB
              </button>
            </div>
          )}

          {activeSection === "dashboard" ? (
            <div className="space-y-4">
              {/* Row 1: 5 KPI Cards */}
              <KpiCards
                totalWalletSol={totalWalletSol}
                availableCapitalSol={availableCapitalSol}
                realizedPnlSol={realizedPnlSol}
                realizedPnlPct={DEMO_KPI_BASE.realizedPnlPct}
                unrealizedPnlSol={unrealizedPnlSol}
                unrealizedPnlPct={DEMO_KPI_BASE.unrealizedChangePct}
                walletChange24hPct={DEMO_KPI_BASE.walletChange24hPct}
                availableChange24hPct={DEMO_KPI_BASE.availableChange24hPct}
                activePositionsCount={positions.length}
                maxPositionsCap={riskSettings.maxPositionsCap}
                solEurRate={DEMO_KPI_BASE.solEurRate}
              />

              {/* Row 2: Portfolio Performance + Trader Ranking */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="lg:col-span-8">
                  <PortfolioChart />
                </div>
                <div className="lg:col-span-4">
                  <TraderRankingCard
                    traders={DEMO_TRADERS}
                    onViewAll={() => setActiveSection("traders")}
                    dataSourceLabel="DEMO DATA"
                  />
                </div>
              </div>

              {/* Row 3: Live Activity + Top Tokens + Risk Management */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                <div className="xl:col-span-4">
                  <LiveActivityCard
                    events={liveActivityItems}
                    emergencyStopped={emergencyStopped}
                    dataSourceLabel={liveActivitySourceLabel}
                  />
                </div>
                <div className="xl:col-span-4">
                  <TopTokensCard
                    tokens={DEMO_TOP_TOKENS}
                    onViewAll={() => setActiveSection("signals")}
                    dataSourceLabel="DEMO DATA"
                  />
                </div>
                <div className="xl:col-span-4">
                  <RiskManagementCard
                    settings={riskSettings}
                    onChange={handleRiskSettingsChange}
                    onOpenSettings={() => setActiveSection("risk")}
                    persistenceBadge={riskPersistenceBadge}
                  />
                </div>
              </div>

              {/* Row 4: Open Positions + System Status */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="lg:col-span-8">
                  <OpenPositionsCard
                    positions={positions}
                    closedPositions={closedPositions}
                    onClosePosition={handleClosePaperPosition}
                    onEmergencyExitAll={handleEmergencyPaperExitAll}
                    emergencyStopped={emergencyStopped}
                    emergencyPaperExitEnabled={riskSettings.emergencyPaperExitEnabled ?? true}
                    onResetDemo={handleResetDemoPositions}
                    onViewAll={() => setActiveSection("positions")}
                    dataSource={positionsSource}
                    isLoading={dbLoading}
                  />
                </div>
                <div className="lg:col-span-4">
                  <SystemStatusCard
                    services={systemServices}
                    emergencyStopped={emergencyStopped}
                  />
                </div>
              </div>
            </div>
          ) : (
            <ModuleOverviewPanel
              section={activeSection}
              logs={logs}
              dbHealth={dbHealth}
              authEmail={authEmail}
              discoveredTraders={discoveredTraders}
              watchlistSummary={watchlistSummary}
              persistedPositions={allPersistedPositions}
              startingCapitalSol={DEMO_KPI_BASE.totalWalletSol}
              traderAnalytics={traderAnalytics}
              reliabilitySummary={liveReliabilitySummary}
              incidents={phase6Incidents}
              healthHistory={phase6HealthHistory}
              heartbeats={phase6Heartbeats}
              notifications={phase6Notifications}
              phase5SchemaReport={phase5SchemaReport}
              rankedTraders={phase7Evaluation.rankedTraders}
              copyConfigsByTraderId={copyConfigsByTraderId}
              globalRiskSettings={riskSettings}
              allocationPlan={phase7Evaluation.allocationPlan}
              validationReport={phase7Evaluation.validationReport}
              operatorStatus={operatorStatus}
              emergencyStopped={emergencyStopped}
              onUpdateTraderCopyConfig={handleUpdateTraderCopyConfig}
              onManualSyncNow={() => void handleSyncOnDemand()}
              onManualPaperProcess={() => void handleManualPaperProcess()}
              onRunReconciliation={handleRunReconciliation}
              onToggleEmergencyStop={handleToggleEmergencyStop}
              onMarkNotificationRead={handleMarkNotificationRead}
              onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
              onAddDiscoveredTrader={handleAddDiscoveredTrader}
              onRemoveDiscoveredTrader={handleRemoveDiscoveredTrader}
              onBackToDashboard={() => setActiveSection("dashboard")}
              onLogSecurityEvent={(msg) => appendLog("GUARD", "wallet-security", msg)}
              onRefreshDatabase={() => void handleSyncOnDemand()}
              onSignIn={handleSignIn}
              onSignOut={handleSignOut}
            />
          )}
        </main>
      </div>
    </div>
  );
}
