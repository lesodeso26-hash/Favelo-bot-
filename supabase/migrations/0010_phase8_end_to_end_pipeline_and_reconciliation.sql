-- =============================================================================
-- Favelo Bot — Phase 8: End-to-End Integration, Data Integrity & Reconciliation
-- =============================================================================
-- Strictly additive migration creating owner-scoped tables for:
--   1. public.pipeline_event_traces     (per-event, per-stage traceable processing history)
--   2. public.reconciliation_reports    (consistency checks across txs, signals, orders, positions, PnL)
--   3. public.sync_coverage_snapshots   (per-wallet sync coverage, staleness & incomplete-history warnings)
--
-- Security & Safety Invariants:
--   - PAPER TRADING ONLY (execution_mode = 'PAPER')
--   - Historical execution records are never silently mutated
--   - Strict InitPlan-optimized RLS: (SELECT auth.uid()) = owner_id
--   - Least-privilege grants: REVOKE ALL FROM PUBLIC, anon
-- =============================================================================

-- 1. pipeline_event_traces
CREATE TABLE IF NOT EXISTS public.pipeline_event_traces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER' CHECK (execution_mode = 'PAPER'),
  idempotency_key TEXT NOT NULL,
  wallet_address TEXT NOT NULL,
  tx_signature TEXT NOT NULL,
  trader_id UUID REFERENCES public.tracked_traders(id) ON DELETE SET NULL,
  classification TEXT NOT NULL CHECK (classification IN ('BUY', 'SELL', 'PARTIAL_SELL', 'UNKNOWN')),
  final_status TEXT NOT NULL CHECK (
    final_status IN ('COMPLETED_PAPER', 'REJECTED', 'SKIPPED_DUPLICATE', 'HALTED', 'FAILED_OUTAGE')
  ),
  failed_stage TEXT,
  rejection_reason TEXT,
  stages JSONB NOT NULL DEFAULT '[]'::jsonb,
  order_id TEXT,
  position_id TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_pipeline_event_traces_owner_time
  ON public.pipeline_event_traces (owner_id, processed_at DESC);

CREATE INDEX IF NOT EXISTS idx_pipeline_event_traces_owner_wallet_sig
  ON public.pipeline_event_traces (owner_id, wallet_address, tx_signature);

-- 2. reconciliation_reports
CREATE TABLE IF NOT EXISTS public.reconciliation_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER' CHECK (execution_mode = 'PAPER'),
  status TEXT NOT NULL CHECK (status IN ('CONSISTENT', 'INCONSISTENCIES_DETECTED')),
  checked_events_count INTEGER NOT NULL DEFAULT 0 CHECK (checked_events_count >= 0),
  checked_signals_count INTEGER NOT NULL DEFAULT 0 CHECK (checked_signals_count >= 0),
  checked_orders_count INTEGER NOT NULL DEFAULT 0 CHECK (checked_orders_count >= 0),
  checked_positions_count INTEGER NOT NULL DEFAULT 0 CHECK (checked_positions_count >= 0),
  inconsistency_count INTEGER NOT NULL DEFAULT 0 CHECK (inconsistency_count >= 0),
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_reports_owner_time
  ON public.reconciliation_reports (owner_id, checked_at DESC);

-- 3. sync_coverage_snapshots
CREATE TABLE IF NOT EXISTS public.sync_coverage_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  trader_id UUID REFERENCES public.tracked_traders(id) ON DELETE SET NULL,
  wallet_address TEXT NOT NULL,
  sync_state TEXT NOT NULL CHECK (sync_state IN ('SYNCED', 'PARTIAL_HISTORY', 'STALE', 'ERROR', 'NEVER_SYNCED')),
  backfill_completed BOOLEAN NOT NULL DEFAULT FALSE,
  last_synced_at TIMESTAMPTZ,
  last_signature TEXT,
  total_events_ingested INTEGER NOT NULL DEFAULT 0 CHECK (total_events_ingested >= 0),
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_coverage_snapshots_owner_wallet_time
  ON public.sync_coverage_snapshots (owner_id, wallet_address, recorded_at DESC);

-- 4. Strict InitPlan-optimized RLS & Least-Privilege Grants
ALTER TABLE public.pipeline_event_traces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reconciliation_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_coverage_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.pipeline_event_traces FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.reconciliation_reports FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.sync_coverage_snapshots FROM PUBLIC, anon;

GRANT SELECT, INSERT ON TABLE public.pipeline_event_traces TO authenticated;
GRANT SELECT, INSERT ON TABLE public.reconciliation_reports TO authenticated;
GRANT SELECT, INSERT ON TABLE public.sync_coverage_snapshots TO authenticated;

DROP POLICY IF EXISTS pipeline_event_traces_owner_all ON public.pipeline_event_traces;
CREATE POLICY pipeline_event_traces_owner_all
  ON public.pipeline_event_traces FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS reconciliation_reports_owner_all ON public.reconciliation_reports;
CREATE POLICY reconciliation_reports_owner_all
  ON public.reconciliation_reports FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS sync_coverage_snapshots_owner_all ON public.sync_coverage_snapshots;
CREATE POLICY sync_coverage_snapshots_owner_all
  ON public.sync_coverage_snapshots FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);
