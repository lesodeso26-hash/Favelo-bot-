import type { RiskLevel, RiskMode } from "../../types/domain";

export type DatabaseHealthStatus =
  | "connecting"
  | "connected"
  | "unconfigured"
  | "unauthenticated"
  | "outage"
  | "security_blocked";

export interface DatabaseHealthReport {
  status: DatabaseHealthStatus;
  message: string;
  latencyMs: number | null;
  checkedAt: string;
}

export type DbErrorCode =
  | "UNCONFIGURED"
  | "UNAUTHENTICATED"
  | "RLS_DENIED"
  | "DUPLICATE"
  | "VALIDATION"
  | "LIVE_TRADING_BLOCKED"
  | "STOP_ACTIVE"
  | "OUTAGE"
  | "UNKNOWN";

export interface DbError {
  code: DbErrorCode;
  message: string;
  rawCode?: string;
}

export type DbResult<T> =
  | { ok: true; data: T; duplicate?: boolean }
  | { ok: false; error: DbError };

// -----------------------------------------------------------------------------
// Typed Database Row Contracts (matching 0001_initial_schema.sql)
// -----------------------------------------------------------------------------

export interface TrackedTraderRow {
  id: string;
  owner_id: string;
  display_name: string;
  status: "active" | "paused" | "archived";
  notes: string | null;
  is_demo: boolean;
  discovery_source?: "pumpfun" | "solana-rpc" | "manual" | "fomo";
  source_handle?: string | null;
  discovered_at?: string;
  source_metadata?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface TraderWalletRow {
  id: string;
  trader_id: string;
  owner_id: string;
  public_address: string;
  chain: "solana";
  label: string | null;
  is_active: boolean;
  verification_status?: "verified" | "unverified";
  verification_source?: string | null;
  verified_at?: string | null;
  last_seen_slot: number;
  created_at: string;
}

export interface TraderScoreRow {
  id: string;
  trader_id: string;
  owner_id: string;
  score: number;
  classification: "verified_strong" | "promising_watch" | "high_risk" | "insufficient_sample";
  breakdown: Record<string, number>;
  explanations: string[];
  scored_at: string;
}

export interface TraderPerformanceRow {
  id: string;
  trader_id: string;
  owner_id: string;
  window_label: "24h" | "7d" | "30d" | "all";
  realized_pnl_pct: number;
  winrate_pct: number;
  total_trades: number;
  volume_sol: number;
  computed_at: string;
}

export interface TraderEventRow {
  id: string;
  owner_id: string;
  trader_wallet_id: string;
  source_adapter: "pumpfun" | "fomo" | "solana-rpc" | "demo";
  idempotency_key: string;
  tx_signature: string;
  slot: number;
  token_mint: string;
  token_symbol: string | null;
  side: "BUY" | "SELL";
  amount_sol: number;
  token_amount: number | null;
  observed_at: string;
  /** Phase 3 metadata columns (migration 0006) */
  classification?: "BUY" | "SELL" | "PARTIAL_SELL" | "UNKNOWN";
  confidence?: number;
  finality?: "processed" | "confirmed" | "finalized";
  partial_sell_pct?: number | null;
  discrepancies?: string[];
  provider_metadata?: Record<string, unknown>;
  detected_at?: string;
}

export interface CopySignalRow {
  id: string;
  owner_id: string;
  trader_event_id: string;
  idempotency_key: string;
  token_mint: string;
  token_symbol: string;
  side: "BUY" | "SELL";
  risk_level: RiskLevel;
  risk_score: number;
  decision: "pending" | "approved" | "rejected" | "executed_paper";
  rejection_reason: string | null;
  created_at: string;
}

export interface BotPositionRow {
  id: string;
  owner_id: string;
  signal_id: string | null;
  execution_mode: "PAPER";
  token_mint: string;
  token_symbol: string;
  token_name: string;
  entry_price_sol: number;
  current_price_sol: number;
  size_sol: number;
  realized_pnl_sol: number;
  status: "open" | "closed";
  opened_at: string;
  closed_at: string | null;
  /** Phase 5 additive columns (migration 0007) */
  source_trader_id?: string | null;
  source_trader_name?: string | null;
  source_wallet_address?: string | null;
  source_tx_signature?: string | null;
  initial_size_sol?: number | null;
  token_quantity?: number;
  initial_token_quantity?: number;
  fees_paid_sol?: number;
  avg_slippage_bps?: number;
  partial_exit_count?: number;
  exit_price_sol?: number | null;
  close_reason?:
    | "copied_sell"
    | "copied_partial_sell"
    | "manual_paper_exit"
    | "emergency_paper_exit"
    | "stop_loss"
    | "take_profit"
    | null;
  is_simulated?: true;
}

export interface BotOrderRow {
  id: string;
  owner_id: string;
  position_id: string | null;
  signal_id: string | null;
  idempotency_key: string;
  execution_mode: "PAPER";
  side: "BUY" | "SELL";
  token_mint: string;
  token_symbol: string;
  requested_sol: number;
  executed_price_sol: number | null;
  status: "simulated_filled" | "rejected" | "halted_by_stop";
  error_message: string | null;
  created_at: string;
  /** Phase 5 additive columns (migration 0007) */
  source_wallet_address?: string | null;
  source_tx_signature?: string | null;
  action_type?: "BUY" | "SELL" | "PARTIAL_SELL" | "EMERGENCY_EXIT";
  token_quantity?: number;
  reference_price_sol?: number | null;
  slippage_bps?: number;
  fee_sol?: number;
  realized_pnl_sol?: number;
  is_simulated?: true;
}

export interface RiskSettingsRow {
  id: string;
  owner_id: string;
  risk_per_trade_pct: number;
  max_position_size_pct: number;
  stop_loss_pct: number;
  take_profit_pct: number;
  daily_loss_limit_pct: number;
  max_open_positions: number;
  risk_mode: RiskMode;
  verified_tokens_only: boolean;
  anti_scam_filter: boolean;
  updated_at: string;
  /** Phase 5 additive columns (migration 0007) */
  max_exposure_per_trader_pct?: number;
  min_liquidity_sol?: number;
  max_slippage_bps?: number;
  pause_on_provider_outage?: boolean;
  emergency_paper_exit_enabled?: boolean;
}

export interface WalletBalanceRow {
  id: string;
  owner_id: string;
  execution_mode: "PAPER";
  total_sol: number;
  available_sol: number;
  realized_pnl_sol: number;
  unrealized_pnl_sol: number;
  recorded_at: string;
}

export interface ExecutionLogRow {
  id: string;
  owner_id: string;
  level: "INFO" | "WARN" | "ERROR" | "GUARD";
  module_name: string;
  message: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface SystemSettingsRow {
  id: string;
  owner_id: string;
  trading_mode: "PAPER_ONLY";
  live_trading_enabled: false;
  auto_trading_enabled?: false;
  emergency_stop_active: boolean;
  emergency_paper_exit_enabled?: boolean;
  last_processed_slot: number;
  last_heartbeat_at: string;
  updated_at: string;
}

export interface WalletSyncCheckpointRow {
  id: string;
  owner_id: string;
  trader_id: string;
  wallet_address: string;
  last_signature: string | null;
  backfill_cursor: string | null;
  backfill_completed: boolean;
  last_slot: number | null;
  last_synced_at: string | null;
  total_events_ingested: number;
  consecutive_failures: number;
  last_error: string | null;
  updated_at: string;
}

export interface SystemIncidentRow {
  id: string;
  owner_id: string;
  component:
    | "solana-rpc"
    | "pumpfun"
    | "fomo"
    | "supabase"
    | "worker"
    | "copy-engine"
    | "risk-engine";
  severity: "info" | "warn" | "critical";
  status: "open" | "recovered";
  title: string;
  detail: string;
  retry_count: number;
  circuit_breaker_state: "CLOSED" | "OPEN" | "HALF_OPEN" | null;
  metadata: Record<string, unknown>;
  occurred_at: string;
  recovered_at: string | null;
}

export interface ProviderHealthHistoryRow {
  id: string;
  owner_id: string;
  provider: "solana-rpc" | "pumpfun" | "fomo" | "supabase" | "worker";
  status: "CONNECTED" | "NOT_CONFIGURED" | "DISABLED" | "ERROR";
  latency_ms: number | null;
  error_message: string | null;
  checked_at: string;
}

export interface WorkerHeartbeatRow {
  id: string;
  owner_id: string;
  worker_name: string;
  status: "ok" | "degraded" | "error";
  cycle_duration_ms: number;
  expected_interval_ms: number;
  missed_cycles: number;
  wallets_synced: number;
  events_ingested: number;
  last_error: string | null;
  recorded_at: string;
}

export interface BotNotificationRow {
  id: string;
  owner_id: string;
  category:
    | "provider_outage"
    | "sync_failed"
    | "db_error"
    | "risk_limit"
    | "paper_entry"
    | "paper_exit"
    | "system_recovery"
    | "stop_activated";
  severity: "info" | "warn" | "critical";
  title: string;
  message: string;
  is_read: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Phase5SchemaVerificationReport {
  checkedAt: string;
  allPresent: boolean;
  tables: Array<{
    table: string;
    ok: boolean;
    detail: string;
  }>;
}

export interface TraderScoringConfigRow {
  id: string;
  owner_id: string;
  version: string;
  is_active: boolean;
  weights: Record<string, number>;
  min_sample_size: number;
  high_confidence_sample_size: number;
  stale_after_hours: number;
  created_at: string;
  updated_at: string;
}

export interface TraderScoringHistoryRow {
  id: string;
  owner_id: string;
  trader_id: string;
  config_version: string;
  execution_mode: "PAPER";
  overall_score: number;
  ranking_category: string;
  confidence_level: "LOW" | "MEDIUM" | "HIGH";
  confidence_score: number;
  sample_size: number;
  data_coverage_pct: number;
  metric_scores: Record<string, unknown>;
  positive_factors: string[];
  negative_factors: string[];
  data_quality_warnings: string[];
  wallet_performance_summary: Record<string, unknown> | null;
  copy_performance_summary: Record<string, unknown> | null;
  computed_at: string;
}

export interface TraderCopySettingsRow {
  id: string;
  owner_id: string;
  trader_id: string;
  execution_mode: "PAPER";
  copy_enabled: boolean;
  is_paused: boolean;
  pause_reason: string | null;
  position_size_multiplier: number;
  max_exposure_pct: number;
  max_open_positions: number;
  max_slippage_bps: number;
  min_liquidity_sol: number;
  individual_risk_limit_pct: number;
  activated_by_user_at: string | null;
  updated_at: string;
}

export interface AllocationRecommendationRow {
  id: string;
  owner_id: string;
  execution_mode: "PAPER";
  total_paper_capital_sol: number;
  total_suggested_sol: number;
  total_actual_sol: number;
  recommendations: unknown[];
  constraints_applied: string[];
  generated_at: string;
}

export interface PerformanceChangeAlertRow {
  id: string;
  owner_id: string;
  trader_id: string;
  alert_type: string;
  severity: "info" | "warn" | "critical";
  title: string;
  explanation: string;
  metrics_snapshot: Record<string, unknown>;
  acknowledged: boolean;
  detected_at: string;
}

export interface StrategyEvaluationRunRow {
  id: string;
  owner_id: string;
  execution_mode: "PAPER";
  config_version: string;
  train_sample_size: number;
  test_sample_size: number;
  data_coverage_pct: number;
  look_ahead_bias_free: boolean;
  optimized_return_pct: number | null;
  baseline_return_pct: number | null;
  optimized_max_drawdown_pct: number | null;
  baseline_max_drawdown_pct: number | null;
  overfitting_risk: "LOW" | "MODERATE" | "HIGH" | "INSUFFICIENT_DATA";
  summary: Record<string, unknown>;
  evaluated_at: string;
}

export interface PipelineEventTraceRow {
  id: string;
  owner_id: string;
  execution_mode: "PAPER";
  idempotency_key: string;
  wallet_address: string;
  tx_signature: string;
  trader_id: string | null;
  classification: "BUY" | "SELL" | "PARTIAL_SELL" | "UNKNOWN";
  final_status: "COMPLETED_PAPER" | "REJECTED" | "SKIPPED_DUPLICATE" | "HALTED" | "FAILED_OUTAGE";
  failed_stage: string | null;
  rejection_reason: string | null;
  stages: unknown[];
  order_id: string | null;
  position_id: string | null;
  processed_at: string;
}

export interface ReconciliationReportRow {
  id: string;
  owner_id: string;
  execution_mode: "PAPER";
  status: "CONSISTENT" | "INCONSISTENCIES_DETECTED";
  checked_events_count: number;
  checked_signals_count: number;
  checked_orders_count: number;
  checked_positions_count: number;
  inconsistency_count: number;
  findings: unknown[];
  summary: Record<string, unknown>;
  checked_at: string;
}

export interface SyncCoverageSnapshotRow {
  id: string;
  owner_id: string;
  trader_id: string | null;
  wallet_address: string;
  sync_state: "SYNCED" | "PARTIAL_HISTORY" | "STALE" | "ERROR" | "NEVER_SYNCED";
  backfill_completed: boolean;
  last_synced_at: string | null;
  last_signature: string | null;
  total_events_ingested: number;
  consecutive_failures: number;
  warnings: string[];
  recorded_at: string;
}

export interface PersistedDashboardSnapshot {
  traders: TrackedTraderRow[];
  wallets: TraderWalletRow[];
  performance: TraderPerformanceRow[];
  events: TraderEventRow[];
  signals: CopySignalRow[];
  positions: BotPositionRow[];
  orders: BotOrderRow[];
  riskSettings: RiskSettingsRow | null;
  latestBalance: WalletBalanceRow | null;
  logs: ExecutionLogRow[];
  systemSettings: SystemSettingsRow | null;
}
