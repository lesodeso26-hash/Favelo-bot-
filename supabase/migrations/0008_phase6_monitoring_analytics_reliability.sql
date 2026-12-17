-- =============================================================================
-- Favelo Bot — Phase 6: Advanced Monitoring, Analytics & Operational Reliability
-- =============================================================================
-- Strictly additive migration creating owner-scoped tables for:
--   1. public.system_incidents          (outages, recovery events, circuit breakers)
--   2. public.provider_health_history   (Solana RPC, Pump.fun, FOMO, Supabase latency/status)
--   3. public.worker_heartbeats         (processing cycles, missed-cycle detection)
--   4. public.bot_notifications         (zero-cost internal alerts & operational feed)
--
-- Security invariants:
--   - Strict InitPlan-optimized RLS: (SELECT auth.uid()) = owner_id
--   - Least-privilege grants: REVOKE ALL FROM PUBLIC, anon
--   - Zero secrets, private keys, or live-trading capabilities
-- =============================================================================

-- 1. system_incidents
CREATE TABLE IF NOT EXISTS public.system_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  component TEXT NOT NULL CHECK (
    component IN ('solana-rpc', 'pumpfun', 'fomo', 'supabase', 'worker', 'copy-engine', 'risk-engine')
  ),
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'recovered')),
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  circuit_breaker_state TEXT CHECK (
    circuit_breaker_state IS NULL OR circuit_breaker_state IN ('CLOSED', 'OPEN', 'HALF_OPEN')
  ),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  recovered_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_system_incidents_owner_occurred
  ON public.system_incidents (owner_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_system_incidents_owner_open
  ON public.system_incidents (owner_id, component, status)
  WHERE status = 'open';

-- 2. provider_health_history
CREATE TABLE IF NOT EXISTS public.provider_health_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  provider TEXT NOT NULL CHECK (
    provider IN ('solana-rpc', 'pumpfun', 'fomo', 'supabase', 'worker')
  ),
  status TEXT NOT NULL CHECK (
    status IN ('CONNECTED', 'NOT_CONFIGURED', 'DISABLED', 'ERROR')
  ),
  latency_ms INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  error_message TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_provider_health_history_owner_time
  ON public.provider_health_history (owner_id, checked_at DESC);

CREATE INDEX IF NOT EXISTS idx_provider_health_history_owner_provider
  ON public.provider_health_history (owner_id, provider, checked_at DESC);

-- 3. worker_heartbeats
CREATE TABLE IF NOT EXISTS public.worker_heartbeats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  worker_name TEXT NOT NULL DEFAULT 'favelo-sync-worker',
  status TEXT NOT NULL CHECK (status IN ('ok', 'degraded', 'error')),
  cycle_duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (cycle_duration_ms >= 0),
  expected_interval_ms INTEGER NOT NULL DEFAULT 60000 CHECK (expected_interval_ms > 0),
  missed_cycles INTEGER NOT NULL DEFAULT 0 CHECK (missed_cycles >= 0),
  wallets_synced INTEGER NOT NULL DEFAULT 0 CHECK (wallets_synced >= 0),
  events_ingested INTEGER NOT NULL DEFAULT 0 CHECK (events_ingested >= 0),
  last_error TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_worker_heartbeats_owner_time
  ON public.worker_heartbeats (owner_id, recorded_at DESC);

-- 4. bot_notifications (zero-cost internal alert feed)
CREATE TABLE IF NOT EXISTS public.bot_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  category TEXT NOT NULL CHECK (
    category IN (
      'provider_outage',
      'sync_failed',
      'db_error',
      'risk_limit',
      'paper_entry',
      'paper_exit',
      'system_recovery',
      'stop_activated'
    )
  ),
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'critical')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bot_notifications_owner_time
  ON public.bot_notifications (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bot_notifications_owner_unread
  ON public.bot_notifications (owner_id, is_read)
  WHERE is_read = FALSE;

-- 5. Enforce strict RLS (InitPlan-optimized) and least-privilege grants
ALTER TABLE public.system_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_health_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bot_notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.system_incidents FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.provider_health_history FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.worker_heartbeats FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.bot_notifications FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE ON TABLE public.system_incidents TO authenticated;
GRANT SELECT, INSERT ON TABLE public.provider_health_history TO authenticated;
GRANT SELECT, INSERT ON TABLE public.worker_heartbeats TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.bot_notifications TO authenticated;

DROP POLICY IF EXISTS system_incidents_owner_all ON public.system_incidents;
CREATE POLICY system_incidents_owner_all
  ON public.system_incidents
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS provider_health_history_owner_all ON public.provider_health_history;
CREATE POLICY provider_health_history_owner_all
  ON public.provider_health_history
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS worker_heartbeats_owner_all ON public.worker_heartbeats;
CREATE POLICY worker_heartbeats_owner_all
  ON public.worker_heartbeats
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS bot_notifications_owner_all ON public.bot_notifications;
CREATE POLICY bot_notifications_owner_all
  ON public.bot_notifications
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);
